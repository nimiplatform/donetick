import './i18n/config'
import './index.css'

import React from 'react'
import ReactDOM from 'react-dom/client'

import StartupScreen from './components/StartupScreen.jsx'
import { initNimiShellForNativeRenderer } from './nimi/shell-bootstrap'

initNimiShellForNativeRenderer()

const marketingHosts = new Set(['donetick.com', 'www.donetick.com'])
// ?site=marketing works in every build, not just dev, so preview deploys on
// *.pages.dev can exercise the marketing bundle. Landing on the app host with
// the flag set just renders the marketing pages — nothing sensitive is gated
// on this.
const isMarketingSite =
  marketingHosts.has(window.location.hostname) ||
  new URLSearchParams(window.location.search).get('site') === 'marketing'

export const Site = React.lazy(async () => {
  if (isMarketingSite) return import('./MarketingApp.jsx')

  // Download/evaluate the app, provision the local household session, and
  // restore offline cache in parallel so cold launch opens straight into the
  // Chores Dashboard with zero login wall.
  const [application] = await Promise.all([
    import('./Application.jsx'),
    import('./nimi/local-session').then(({ ensureLocalHouseholdSession }) =>
      ensureLocalHouseholdSession(),
    ),
    import('./utils/AuthSession.js').then(({ restoreSession }) =>
      restoreSession(),
    ),
  ])
  return application
})

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <React.Suspense fallback={<StartupScreen />}>
      <Site />
    </React.Suspense>
  </React.StrictMode>,
)
