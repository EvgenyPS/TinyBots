/**
 * Окно TinyBots. Сразу показывает загрузку, sidecar поднимает в фоне.
 * Токен сессии живёт в памяти: в argv не кладётся, на диск не пишется, в журнал не попадает.
 * В страницу он попадает только при origin http://tauri.localhost.
 * Внешний http(s) открывается в системном браузере, само окно туда не переходит.
 * Если порт уже занят, окно показывает ошибку и к чужому процессу не ходит.
 * Ожидание sidecar не держит главный поток: иначе WebView2 не создаётся, пока процесс не ответит.
 */

mod spawn;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::webview::NewWindowResponse;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const BUSY: &str = "Порт 8787 занят другим процессом";
const FAILED: &str = "Сервер не стартовал";
const WAIT_LIMIT: Duration = Duration::from_secs(15);
const HANDOFF_WATCHDOG_FULL: Duration = Duration::from_millis(2500);
const HANDOFF_WATCHDOG_SHORT: Duration = Duration::from_millis(1000);
const FAIL_FADE: Duration = Duration::from_millis(300);
const INTRO_MIN: Duration = Duration::from_millis(5000);
/// Одна строка в каталоге данных: версия, которую уже показали на пульте.
const LAST_SHOWN: &str = "last-shown-version";
/// Сторож и повторный ready не должны открыть пульт дважды.
static CONSOLE_CLAIMED: AtomicBool = AtomicBool::new(false);

struct BootClock {
    opened: Instant,
}

struct Sidecar {
    child: Mutex<Option<Arc<spawn::OwnedProc>>>,
    #[cfg(windows)]
    job: Mutex<Option<job::KillOnClose>>,
    stop: Arc<AtomicBool>,
}

struct BootNote {
    text: Mutex<Option<(String, String)>>,
}

enum LaunchEnd {
    Ready,
    Busy,
    Failed(String),
    Stopped,
}

fn random_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).expect("CSPRNG");
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(64);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0xf) as usize] as char);
    }
    out
}

fn open_external(url: &str) {
    let Ok(parsed) = tauri::Url::parse(url) else {
        return;
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return;
    }
    // Свободная функция плагина, не команда окна. У страницы нет opener:allow-open-url.
    let _ = tauri_plugin_opener::open_url(url, None::<&str>);
}

fn js_string(value: &str) -> String {
    let mut out = String::from('"');
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '<' | '>' | '&' => out.push_str(&format!("\\u{:04x}", ch as u32)),
            c if c.is_control() => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn failure_js(reason: &str, log_path: &str) -> String {
    format!(
        "(()=>{{const put=(id,value)=>{{let n=document.getElementById(id);if(!n){{n=document.createElement('p');n.id=id;document.body.appendChild(n);}}n.textContent=value;}};put('reason',{reason});put('log',{log});}})()",
        reason = js_string(reason),
        log = js_string(log_path),
    )
}

fn open_window(app: &tauri::AppHandle, page: &str, script: Option<&str>, width: f64, height: f64) -> tauri::Result<()> {
    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App(page.into()))
        .title("TinyBots")
        .inner_size(width, height)
        .on_navigation(|url| tinybots_nav::allow_navigation(url, open_external))
        .on_new_window(|url, _features| {
            if tinybots_nav::navigation_effect(&url) == tinybots_nav::NavEffect::OpenExternal {
                open_external(url.as_str());
            }
            NewWindowResponse::Deny
        })
        .on_page_load(|window, payload| {
            use tauri::webview::PageLoadEvent;
            if payload.event() != PageLoadEvent::Finished {
                return;
            }
            if !payload.url().path().ends_with("server-failed.html") {
                return;
            }
            let Some(note) = window.try_state::<BootNote>() else {
                return;
            };
            let stored = note.text.lock().ok().and_then(|guard| guard.clone());
            drop(note);
            if let Some((reason, log_path)) = stored {
                let _ = window.eval(failure_js(&reason, &log_path));
            }
        });
    if let Some(script) = script {
        builder = builder.initialization_script(script);
    }
    // Ранний port-busy 720×420 меньше этого минимума, его не сжимаем.
    if width >= 960.0 {
        builder = builder.min_inner_size(960.0, 600.0);
    }
    builder.build()?;
    Ok(())
}

fn app_page(name: &str) -> Option<tauri::Url> {
    tauri::Url::parse(&format!("http://tauri.localhost/{name}")).ok()
}

fn stop_sidecar(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<Sidecar>() else {
        return;
    };
    state.stop.store(true, Ordering::SeqCst);
    let child = state.child.lock().ok().and_then(|mut slot| slot.take());
    #[cfg(windows)]
    let job = state.job.lock().ok().and_then(|mut slot| slot.take());
    drop(state);
    if let Some(child) = child {
        child.kill();
    }
    #[cfg(windows)]
    drop(job);
}

fn note_failure(app: &tauri::AppHandle, token: &str, reason: &str, log_path: &str) {
    let Some(note) = app.try_state::<BootNote>() else {
        return;
    };
    if let Ok(mut guard) = note.text.lock() {
        *guard = Some((tinybots_log::redact(reason, token), log_path.to_string()));
    };
}

fn navigate(app: &tauri::AppHandle, page: &str) {
    let target = app_page(page);
    let console = page == "index.html" || page == "setup.html";
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
        if app.try_state::<Sidecar>().is_some_and(|state| state.stop.load(Ordering::SeqCst)) {
            return;
        }
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        // location.replace страницы мог уже сменить адрес, пока колбэк ждал главный поток.
        if console {
            if window.url().ok().is_some_and(|url| landed_path(url.path())) {
                return;
            }
        }
        if let Some(url) = target {
            let _ = window.navigate(url);
        }
    });
}

fn console_path(path: &str) -> bool {
    let path = path.split(['?', '#']).next().unwrap_or(path);
    path == "/index.html" || path == "index.html" || path.ends_with("/index.html")
}

/// Каркас мастера — файл setup.html: у Tauri нет маршрута без расширения.
fn setup_path(path: &str) -> bool {
    let path = path.split(['?', '#']).next().unwrap_or(path);
    path == "/setup.html"
        || path == "setup.html"
        || path.ends_with("/setup.html")
        || path == "/setup"
        || path == "setup"
        || path.ends_with("/setup")
}

fn landed_path(path: &str) -> bool {
    console_path(path) || setup_path(path)
}

/// На пульт или в мастер заходим один раз. Уже открытая страница переход не
/// заказывает и флаг не занимает. Иначе compare_exchange пропускает ровно один вызов.
fn should_open_console(path: &str, claimed: &AtomicBool) -> bool {
    if landed_path(path) {
        return false;
    }
    claimed
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok()
}

/// Нет файла или другая версия — полное интро. Та же строка, с trim — короткое.
fn mode_from_seen(seen: Option<&str>, now: &str) -> &'static str {
    if seen.map(str::trim) == Some(now) {
        "short"
    } else {
        "full"
    }
}

fn handoff_mode(app: &tauri::AppHandle) -> &'static str {
    let now = app.package_info().version.to_string();
    let seen = app
        .path()
        .app_data_dir()
        .ok()
        .and_then(|dir| std::fs::read_to_string(dir.join(LAST_SHOWN)).ok());
    mode_from_seen(seen.as_deref(), now.as_str())
}

/// Сначала пишем временный файл в том же каталоге, затем rename.
/// Обрыв до переименования не оставляет обрезанную строку версии.
fn write_shown_atomic(dir: &std::path::Path, version: &str) -> std::io::Result<()> {
    let dest = dir.join(LAST_SHOWN);
    let tmp = dir.join(format!("{LAST_SHOWN}.tmp"));
    {
        let mut file = std::fs::File::create(&tmp)?;
        use std::io::Write;
        file.write_all(version.as_bytes())?;
        file.sync_all()?;
    }
    std::fs::rename(&tmp, &dest)?;
    Ok(())
}

fn remember_shown(app: &tauri::AppHandle) {
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    let _ = std::fs::create_dir_all(&dir);
    let _ = write_shown_atomic(&dir, &app.package_info().version.to_string());
}

/// Нет своего config.yaml или файл из пробелов — мастер. Так же решает сервер.
/// Ошибка чтения существующего файла — не пустой конфиг, открываем пульт.
fn dest_from_config(found: bool, text: Option<&str>) -> &'static str {
    if !found {
        return "wizard";
    }
    match text {
        Some(body) if body.trim().is_empty() => "wizard",
        _ => "rail",
    }
}

fn launch_dest(dir: &std::path::Path) -> &'static str {
    let file = dir.join("config.yaml");
    match std::fs::read_to_string(&file) {
        Ok(text) => dest_from_config(true, Some(&text)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => dest_from_config(false, None),
        Err(_) => dest_from_config(true, None),
    }
}

/// Четыре константы. В страницу не попадает ничего, кроме handoff, dest и state.
fn handoff_eval(mode: &str, dest: &str) -> &'static str {
    match (mode, dest) {
        ("full", "wizard") => "document.documentElement.dataset.handoff=\"full\";document.documentElement.dataset.dest=\"wizard\";document.documentElement.dataset.state=\"ready\"",
        ("full", _) => "document.documentElement.dataset.handoff=\"full\";document.documentElement.dataset.dest=\"rail\";document.documentElement.dataset.state=\"ready\"",
        (_, "wizard") => "document.documentElement.dataset.handoff=\"short\";document.documentElement.dataset.dest=\"wizard\";document.documentElement.dataset.state=\"ready\"",
        _ => "document.documentElement.dataset.handoff=\"short\";document.documentElement.dataset.dest=\"rail\";document.documentElement.dataset.state=\"ready\"",
    }
}

fn handoff_page(dest: &str) -> &'static str {
    if dest == "wizard" {
        "setup.html"
    } else {
        "index.html"
    }
}

/// Ждём, пока окно загрузки реально открыто: часы ставятся после `open_window`.
fn wait_boot_clock(app: &tauri::AppHandle) -> Option<Instant> {
    loop {
        if let Some(clock) = app.try_state::<BootClock>() {
            return Some(clock.opened);
        }
        let stopped = app
            .try_state::<Sidecar>()
            .is_some_and(|state| state.stop.load(Ordering::SeqCst));
        if stopped {
            return None;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Режим решаем до паузы. full ждёт 5 с с момента, когда окно уже видно.
/// short сигналит ready сразу: повторный запуск не дольше 0,3 с после готовности.
/// Куда сажать знак — по своему config.yaml в каталоге данных, до eval.
/// Версию пишем только если окно есть. Сторож открывает страницу не больше одного раза.
fn leave_ready(app: &tauri::AppHandle) {
    let Some(opened) = wait_boot_clock(app) else {
        return;
    };
    let mode = handoff_mode(app);
    let dest = launch_dest(&user_data_dir(app));
    if mode != "short" {
        let rest = INTRO_MIN.saturating_sub(opened.elapsed());
        if !rest.is_zero() {
            std::thread::sleep(rest);
        }
    }
    // handoff и dest раньше state: наблюдатель читает уже выставленные константы.
    let js = handoff_eval(mode, dest);
    let had_window = app.get_webview_window("main").is_some();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval(js);
    }
    std::thread::sleep(if mode == "full" {
        HANDOFF_WATCHDOG_FULL
    } else {
        HANDOFF_WATCHDOG_SHORT
    });
    let path = app
        .get_webview_window("main")
        .and_then(|window| window.url().ok())
        .map(|url| url.path().to_string())
        .unwrap_or_default();
    let still_loading = path.ends_with("/loading.html");
    // Таймаут 15 с уже мог открыть ошибку, не гася sidecar. Готовность всё равно ведёт на страницу назначения.
    let timeout_page = path.ends_with("/server-failed.html");
    if (still_loading || timeout_page) && should_open_console(&path, &CONSOLE_CLAIMED) {
        navigate(app, handoff_page(dest));
    }
    // Окно могло появиться уже после eval: версию пишем, только если пульт есть чему показать.
    let showed = had_window || app.get_webview_window("main").is_some();
    if showed {
        remember_shown(app);
    }
}

/// Ошибка и таймаут: погасить за 300 мс и открыть страницу. Версию не пишем.
fn leave(app: &tauri::AppHandle, kind: &str, page: &str) {
    if kind == "fail" {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.eval("document.documentElement.dataset.state=\"fail\"");
        }
        std::thread::sleep(FAIL_FADE);
    }
    navigate(app, page);
}

fn show_result(app: &tauri::AppHandle, token: &str, end: LaunchEnd, log_path: &str) {
    match &end {
        LaunchEnd::Stopped => {}
        LaunchEnd::Ready => leave_ready(app),
        LaunchEnd::Busy => leave(app, "fail", "port-busy.html"),
        LaunchEnd::Failed(reason) => {
            note_failure(app, token, reason, log_path);
            leave(app, "fail", "server-failed.html");
        }
    }
}

fn log_line(log: &Mutex<tinybots_log::LaunchLog>, text: &str) {
    if let Ok(mut guard) = log.lock() {
        guard.line(text);
    }
}

fn log_ready(log: &Mutex<tinybots_log::LaunchLog>, started: Instant) {
    let ms = started.elapsed().as_millis();
    log_line(log, &format!("готовность: stdout {ms} мс"));
}

/// Каталог данных Tauri: на Windows это %APPDATA%\app.tinybots.desktop.
/// Установщик эту папку не перезаписывает.
fn user_data_dir(app: &tauri::AppHandle) -> std::path::PathBuf {
    let dir = app.path().app_data_dir().unwrap_or_else(|_| {
        let base = std::env::var_os("APPDATA")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|home| {
                    let mut path = std::path::PathBuf::from(home);
                    path.push(".local");
                    path.push("share");
                    path
                })
            })
            .unwrap_or_else(std::env::temp_dir);
        base.join("app.tinybots.desktop")
    });
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn run_sidecar(
    app: &tauri::AppHandle,
    token: &str,
    stop: &Arc<AtomicBool>,
    log: &Arc<Mutex<tinybots_log::LaunchLog>>,
    log_path: &str,
) -> LaunchEnd {
    let Some(program) = spawn::program_path() else {
        log_line(log, "sidecar не найден рядом с окном");
        log_line(log, &format!("рядом: {}", spawn::sibling_names()));
        return LaunchEnd::Failed("Sidecar не найден рядом с окном".into());
    };
    log_line(log, &format!("sidecar: {}", program.display()));
    let cwd = user_data_dir(app);
    log_line(log, &format!("данные: {}", cwd.display()));
    log_line(log, &format!("cwd: {}", cwd.display()));

    let abandon = Arc::new(AtomicBool::new(false));
    let ready = Arc::new(AtomicBool::new(false));
    let (tx, rx) = std::sync::mpsc::channel();
    let token_bg = token.to_string();
    let log_bg = Arc::clone(log);
    let stop_bg = Arc::clone(stop);
    let abandon_bg = Arc::clone(&abandon);
    let ready_bg = Arc::clone(&ready);
    let program_bg = program.clone();
    let cwd_bg = cwd.clone();
    std::thread::spawn(move || {
        let result = spawn::start(
            &program_bg,
            &cwd_bg,
            &token_bg,
            log_bg,
            &stop_bg,
            &abandon_bg,
            ready_bg,
        );
        let _ = tx.send(result);
    });

    let started = Instant::now();
    let proc = loop {
        if stop.load(Ordering::SeqCst) {
            abandon.store(true, Ordering::SeqCst);
            if let Ok(Ok(proc)) = rx.try_recv() {
                proc.kill();
            }
            log_line(log, "остановлено закрытием окна");
            return LaunchEnd::Stopped;
        }
        if started.elapsed() >= WAIT_LIMIT {
            abandon.store(true, Ordering::SeqCst);
            if let Ok(Ok(proc)) = rx.try_recv() {
                proc.kill();
            }
            log_line(log, "таймаут 15 с");
            return LaunchEnd::Failed("Сервер не ответил за 15 с".into());
        }
        match rx.try_recv() {
            Ok(Ok(proc)) => break proc,
            Ok(Err(message)) => {
                log_line(log, &message);
                if stop.load(Ordering::SeqCst) {
                    return LaunchEnd::Stopped;
                }
                return LaunchEnd::Failed(message);
            }
            Err(std::sync::mpsc::TryRecvError::Empty) => std::thread::sleep(Duration::from_millis(50)),
            Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                log_line(log, "поток запуска оборвался");
                return LaunchEnd::Failed(FAILED.into());
            }
        }
    };

    log_line(log, &format!("процесс запущен pid={}", proc.pid()));
    if let Some(state) = app.try_state::<Sidecar>() {
        if let Ok(mut slot) = state.child.lock() {
            *slot = Some(Arc::clone(&proc));
        }
        #[cfg(windows)]
        if let Ok(mut slot) = state.job.lock() {
            *slot = job::assign(proc.pid());
        }
    }

    let mut noted_timeout = false;
    loop {
        if stop.load(Ordering::SeqCst) {
            proc.kill();
            log_line(log, "остановлено закрытием окна");
            return LaunchEnd::Stopped;
        }
        if let Some(code) = proc.try_wait() {
            let _ = std::thread::sleep(Duration::from_millis(150));
            log_line(log, &format!("код выхода {code}"));
            if !spawn::port_free() {
                log_line(log, "порт занят чужим процессом");
                return LaunchEnd::Busy;
            }
            return LaunchEnd::Failed(format!("Sidecar завершился с кодом {code}"));
        }
        // Готовность — только строка нашего stdout. Токен на порт не шлём:
        // до строки слушателем может быть чужой процесс.
        if ready.load(Ordering::SeqCst) {
            log_ready(log, started);
            return LaunchEnd::Ready;
        }
        let without = spawn::read_status();
        if without == Some(200) {
            proc.kill();
            log_line(log, "порт занят чужим процессом");
            return LaunchEnd::Busy;
        }
        if !noted_timeout && started.elapsed() >= WAIT_LIMIT {
            noted_timeout = true;
            log_line(log, "таймаут 15 с");
            note_failure(app, token, "Сервер не ответил за 15 с", log_path);
            leave(app, "fail", "server-failed.html");
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn supervise(app: tauri::AppHandle, token: String, stop: Arc<AtomicBool>) {
    let log = Arc::new(Mutex::new(tinybots_log::LaunchLog::open(&token)));
    let log_path = log
        .lock()
        .ok()
        .map(|guard| guard.path().display().to_string())
        .unwrap_or_else(|| tinybots_log::log_dir().join("launch.log").display().to_string());
    log_line(&log, "старт");
    let end = run_sidecar(&app, &token, &stop, &log, &log_path);
    if let Ok(mut guard) = log.lock() {
        guard.finish();
    }
    if matches!(end, LaunchEnd::Failed(_) | LaunchEnd::Busy) {
        if let Some(state) = app.try_state::<Sidecar>() {
            if let Some(child) = state.child.lock().ok().and_then(|mut slot| slot.take()) {
                child.kill();
            }
            #[cfg(windows)]
            {
                let _job = state.job.lock().ok().and_then(|mut slot| slot.take());
            }
        }
    }
    show_result(&app, &token, end, &log_path);
}

fn boot(app: &tauri::AppHandle) -> tauri::Result<()> {
    if !spawn::port_free() {
        open_window(app, "port-busy.html", None, 720.0, 420.0)?;
        let mut log = tinybots_log::LaunchLog::open("");
        log.line("порт 8787 занят до старта sidecar");
        return Ok(());
    }
    let token = random_token();
    let script = tinybots_nav::session_script(&token).expect("токен 64 hex");
    let stop = Arc::new(AtomicBool::new(false));
    app.manage(Sidecar {
        child: Mutex::new(None),
        #[cfg(windows)]
        job: Mutex::new(None),
        stop: Arc::clone(&stop),
    });
    app.manage(BootNote {
        text: Mutex::new(None),
    });
    let background = app.clone();
    std::thread::spawn(move || supervise(background, token, stop));
    if let Err(error) = open_window(app, "loading.html", Some(&script), 1440.0, 900.0) {
        if let Some(state) = app.try_state::<Sidecar>() {
            state.stop.store(true, Ordering::SeqCst);
        }
        return Err(error);
    }
    // Часы после окна: 5 с считаются от видимой загрузки, не от старта потока.
    app.manage(BootClock {
        opened: Instant::now(),
    });
    Ok(())
}

#[cfg(windows)]
mod job {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    /// Владеет HANDLE. Указатель сам по себе не Send, а состояние окна должно
    /// переезжать между потоками Tauri, поэтому храним адрес как число.
    pub struct KillOnClose(isize);

    // SAFETY: дескриптор принадлежит только этой структуре и закрывается в Drop.
    unsafe impl Send for KillOnClose {}

    pub fn assign(pid: u32) -> Option<KillOnClose> {
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const _,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if configured == 0 {
                CloseHandle(job);
                return None;
            }
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process.is_null() {
                CloseHandle(job);
                return None;
            }
            let assigned = AssignProcessToJobObject(job, process);
            CloseHandle(process);
            if assigned == 0 {
                CloseHandle(job);
                return None;
            }
            Some(KillOnClose(job as isize))
        }
    }

    impl Drop for KillOnClose {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0 as HANDLE);
            }
        }
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .setup(|app| {
            boot(app.handle())?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("окно")
        .run(|app, event| match event {
            RunEvent::Exit => stop_sidecar(app),
            RunEvent::WindowEvent {
                event: WindowEvent::Destroyed,
                ..
            } => stop_sidecar(app),
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::spawn::listening_pid;
    use super::{
        dest_from_config, handoff_eval, mode_from_seen, should_open_console, write_shown_atomic,
        HANDOFF_WATCHDOG_FULL, HANDOFF_WATCHDOG_SHORT, INTRO_MIN, LAST_SHOWN,
    };
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    #[test]
    fn handoff_full_without_same_version() {
        assert_eq!(mode_from_seen(None, "0.3.7"), "full");
        assert_eq!(mode_from_seen(Some("0.3.6"), "0.3.7"), "full");
        assert_eq!(mode_from_seen(Some(""), "0.3.7"), "full");
        assert_eq!(mode_from_seen(Some("0.3.7"), "0.3.7"), "short");
        assert_eq!(mode_from_seen(Some("0.3.7\n"), "0.3.7"), "short");
        assert_eq!(mode_from_seen(Some("  0.3.7\r\n"), "0.3.7"), "short");
    }

    #[test]
    fn handoff_watchdog_and_intro_min() {
        assert_eq!(HANDOFF_WATCHDOG_SHORT, Duration::from_millis(1000));
        assert_eq!(HANDOFF_WATCHDOG_FULL, Duration::from_millis(2500));
        assert_eq!(INTRO_MIN, Duration::from_millis(5000));
        assert_eq!(LAST_SHOWN, "last-shown-version");
    }

    #[test]
    fn console_opens_once_even_if_watchdog_races_the_page() {
        let gate = AtomicBool::new(false);
        assert!(should_open_console("/loading.html", &gate));
        assert!(!should_open_console("/loading.html", &gate));
        assert!(!should_open_console("/server-failed.html", &gate));

        let during_replace = AtomicBool::new(false);
        assert!(!should_open_console("/index.html", &during_replace));
        assert!(!should_open_console("/app/index.html", &during_replace));
        assert!(!should_open_console("/setup.html", &during_replace));
        assert!(!should_open_console("/setup.html?step=project", &during_replace));
        assert!(!should_open_console("/setup", &during_replace));
        assert!(!during_replace.load(Ordering::SeqCst));
        assert!(should_open_console("/loading.html", &during_replace));
        assert!(!should_open_console("/loading.html", &during_replace));
    }

    #[test]
    fn wizard_when_config_missing_or_blank() {
        assert_eq!(dest_from_config(false, None), "wizard");
        assert_eq!(dest_from_config(true, Some("")), "wizard");
        assert_eq!(dest_from_config(true, Some(" \n\t")), "wizard");
        assert_eq!(dest_from_config(true, Some("schema_version: 1\n")), "rail");
        assert_eq!(dest_from_config(true, None), "rail");
    }

    #[test]
    fn handoff_eval_sets_dest_before_state() {
        let full_wizard = handoff_eval("full", "wizard");
        assert!(full_wizard.find("dataset.handoff").unwrap() < full_wizard.find("dataset.dest").unwrap());
        assert!(full_wizard.find("dataset.dest").unwrap() < full_wizard.find("dataset.state").unwrap());
        assert!(full_wizard.contains("dataset.dest=\"wizard\""));
        assert!(handoff_eval("short", "rail").contains("dataset.dest=\"rail\""));
        assert!(handoff_eval("short", "wizard").contains("dataset.handoff=\"short\""));
        assert_eq!(super::handoff_page("wizard"), "setup.html");
        assert_eq!(super::handoff_page("rail"), "index.html");
    }

    #[test]
    fn last_shown_version_is_renamed_into_place() {
        let dir = std::env::temp_dir().join(format!("tinybots-shown-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        write_shown_atomic(&dir, "0.3.7").unwrap();
        let published = dir.join(LAST_SHOWN);
        assert_eq!(std::fs::read_to_string(&published).unwrap(), "0.3.7");
        write_shown_atomic(&dir, "0.3.8").unwrap();
        assert_eq!(std::fs::read_to_string(&published).unwrap(), "0.3.8");
        assert!(!dir.join(format!("{LAST_SHOWN}.tmp")).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn netstat_only_exact_loopback() {
        let text = "\
TCP    0.0.0.0:8787           0.0.0.0:0              LISTENING       11
TCP    127.0.0.1:8787         0.0.0.0:0              LISTENING       42
TCP    127.0.0.1:87870        0.0.0.0:0              LISTENING       99
TCP    127.0.0.1:80           0.0.0.0:0              LISTENING       7
";
        assert_eq!(listening_pid(text, 8787), Some(42));
    }
}
