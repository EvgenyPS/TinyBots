/**
 * FILE: apps/web/src/App.tsx
 * НАЗНАЧЕНИЕ: корень страницы. /setup — мастер. Корень без своего конфига тоже открывает мастер.
 * ВХОД: адрес и GET /api/setup. Демо остаётся по ?demo=1, файл при этом не пишется.
 * ВЫХОД: мастер или пульт. Список каркаса /api/bots страница не рисует.
 */

import { lazy, Suspense, useEffect, useState } from 'react'
import { Dashboard } from './ui/v6-shell'

// Мастер тянет пресеты схемы. На пульте этот кусок не нужен, поэтому грузится отдельно.
const SetupWizard = lazy(() => import('./ui/setup-wizard').then((mod) => ({ default: mod.SetupWizard })))

type Gate = 'pending' | 'wizard' | 'dash'

function isRequired(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false
  }
  return (value as { required?: unknown }).required === true
}

function isWizardPath(path: string): boolean {
  return path === '/setup' || path === '/setup.html'
}

export function App() {
  const path = window.location.pathname.replace(/\/+$/, '') || '/'
  const wizardPath = isWizardPath(path)
  const demo = new URLSearchParams(window.location.search).get('demo') === '1'
  const [gate, setGate] = useState<Gate>(wizardPath ? 'wizard' : 'pending')

  useEffect(() => {
    if (wizardPath || demo) {
      setGate(wizardPath ? 'wizard' : 'dash')
      return
    }
    let cancelled = false
    fetch('/api/setup', { cache: 'no-store' })
      .then(async (res) => {
        const body: unknown = await res.json()
        if (cancelled) {
          return
        }
        setGate(isRequired(body) ? 'wizard' : 'dash')
      })
      .catch(() => {
        if (!cancelled) {
          setGate('dash')
        }
      })
    return () => {
      cancelled = true
    }
  }, [wizardPath, demo])

  if (gate === 'pending') {
    return <main className="setup" data-testid="loading">Загрузка</main>
  }
  if (gate === 'wizard') {
    return (
      <Suspense fallback={<main className="setup" data-testid="setup-loading">Загрузка мастера</main>}>
        <SetupWizard />
      </Suspense>
    )
  }
  return <Dashboard />
}
