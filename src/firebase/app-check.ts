/**
 * Awarely — Firebase App Check Configuration
 *
 * Environment separation:
 * - LOCAL DEVELOPMENT (`import.meta.env.DEV === true`, browser, `localhost`/`127.0.0.1`,
 *   outside automated tests):
 *     Activates Firebase App Check debug mode (`FIREBASE_APPCHECK_DEBUG_TOKEN = true`)
 *     using a debug-only placeholder provider so the SDK generates/uses the locally
 *     registered debug token without triggering Enterprise domain checks on localhost.
 * - PRODUCTION (`!import.meta.env.DEV`):
 *     Uses `ReCaptchaEnterpriseProvider` (Fraud Defense / reCAPTCHA Enterprise)
 *     reading `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`, strictly limited to the approved
 *     Awarely production hostnames and project ID `awarely-safety`.
 *     Debug mode is statically dead-code-eliminated by Vite/Rollup.
 * - AUTOMATED TESTS:
 *     Skipped automatically unless explicitly overridden in mocked unit tests.
 *
 * Never hardcodes, captures, persists, or logs any debug token, App Check token,
 * or Gemini API key.
 */

import type { FirebaseApp } from 'firebase/app'
import {
  CustomProvider,
  ReCaptchaEnterpriseProvider,
  initializeAppCheck,
  type AppCheck,
} from 'firebase/app-check'
import { isFirebaseConfigured } from '@/config/firebase.config'

export const EXPECTED_FIREBASE_PROJECT_ID = 'awarely-safety'
export const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1'])
export const APPROVED_PRODUCTION_HOSTNAMES = new Set([
  'awarely-safety.web.app',
  'awarely-safety.firebaseapp.com',
])

const APP_CHECK_STATE_SYMBOL = Symbol.for('awarely.firebase.appCheck.state')

export type AppCheckProviderKind = 'debug' | 'enterprise' | 'none'

interface AppCheckDebugGlobal {
  FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean | string
}

interface AppCheckSingletonState {
  app: FirebaseApp | null
  appCheck: AppCheck | null
  initialized: boolean
  debugModeActive: boolean
  providerType: AppCheckProviderKind
  diagnosticReason: string | null
  warnedOnce: boolean
}

export interface AppCheckDiagnosticStatus {
  firebaseInitialized: boolean
  projectId: string | null
  appCheckInitialized: boolean
  debugModeActive: boolean
  providerType: AppCheckProviderKind
  diagnosticReason: string | null
}

export interface AppCheckEnvironmentCheckInput {
  isDev?: boolean
  mode?: string
  isBrowser?: boolean
  hostname?: string
  isAutomatedTest?: boolean
  enterpriseSiteKey?: string
}

function getSingletonState(): AppCheckSingletonState {
  const holder = globalThis as Record<symbol, AppCheckSingletonState | undefined>
  if (!holder[APP_CHECK_STATE_SYMBOL]) {
    holder[APP_CHECK_STATE_SYMBOL] = {
      app: null,
      appCheck: null,
      initialized: false,
      debugModeActive: false,
      providerType: 'none',
      diagnosticReason: null,
      warnedOnce: false,
    }
  }
  return holder[APP_CHECK_STATE_SYMBOL]!
}

function detectAutomatedTestEnvironment(mode: string): boolean {
  if (mode === 'test') return true

  const g = globalThis as Record<string, unknown>
  if ('__vitest_worker__' in g || '__vitest_environment__' in g) return true

  const maybeProcess = g.process as { env?: Record<string, string | undefined> } | undefined
  if (maybeProcess?.env?.VITEST || maybeProcess?.env?.NODE_ENV === 'test') {
    return true
  }

  if (typeof navigator !== 'undefined' && navigator.webdriver === true) {
    return true
  }

  return false
}

/**
 * Pure predicate deciding whether Firebase App Check debug mode may be enabled.
 * Strictly true ONLY in non-test local DEV browser sessions on localhost/127.0.0.1.
 */
export function shouldEnableAppCheckDebugMode(
  overrides: AppCheckEnvironmentCheckInput = {},
): boolean {
  const isDev = overrides.isDev ?? import.meta.env.DEV === true
  if (!isDev) return false

  const mode = overrides.mode ?? import.meta.env.MODE ?? ''
  const isBrowser =
    overrides.isBrowser ??
    (typeof window !== 'undefined' &&
      typeof document !== 'undefined' &&
      typeof self !== 'undefined')
  if (!isBrowser) return false

  const hostname =
    overrides.hostname ??
    (typeof window !== 'undefined' ? window.location.hostname : '')
  if (!LOCALHOST_HOSTNAMES.has(hostname)) return false

  const isAutomatedTest =
    overrides.isAutomatedTest ?? detectAutomatedTestEnvironment(mode)
  if (isAutomatedTest) return false

  return true
}

function warnOnce(state: AppCheckSingletonState, message: string): void {
  if (state.warnedOnce) return
  state.warnedOnce = true
  console.warn(`[Awarely] ${message}`)
}

/**
 * Initialize Firebase App Check once for the provided FirebaseApp instance.
 * Must be called BEFORE instantiating Auth, Firestore, Storage, Functions, or AI.
 */
export function initAppCheck(
  app: FirebaseApp,
  envOverrides?: AppCheckEnvironmentCheckInput,
): AppCheck | null {
  const state = getSingletonState()

  // Strict idempotency across React Strict Mode and Vite HMR
  if (state.initialized && state.app === app) {
    return state.appCheck
  }

  // Never attempt live App Check initialization outside configured browser environments
  if (!isFirebaseConfigured || typeof window === 'undefined') {
    return null
  }

  try {
    const isDevBuild = envOverrides?.isDev ?? import.meta.env.DEV === true
    const mode = envOverrides?.mode ?? import.meta.env.MODE ?? ''
    const isAutomatedTest =
      envOverrides?.isAutomatedTest ?? detectAutomatedTestEnvironment(mode)
    const hostname =
      envOverrides?.hostname ??
      (typeof window !== 'undefined' ? window.location.hostname : '')
    const projectId = app?.options?.projectId ?? null
    const enterpriseSiteKey = (
      envOverrides?.enterpriseSiteKey ??
      (import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY as string | undefined) ??
      ''
    ).trim()

    let provider: ReCaptchaEnterpriseProvider | CustomProvider
    let providerType: AppCheckProviderKind = 'none'
    let debugModeEnabled = false

    // 1. LOCAL DEVELOPMENT DEBUG BRANCH
    // Static `import.meta.env.DEV` gate guarantees Vite/Rollup dead-code-eliminates
    // the entire debug token assignment from production builds.
    if (import.meta.env.DEV && shouldEnableAppCheckDebugMode(envOverrides)) {
      const debugGlobal = self as unknown as AppCheckDebugGlobal
      debugGlobal.FIREBASE_APPCHECK_DEBUG_TOKEN = true
      debugModeEnabled = true
      providerType = 'debug'
      provider = new CustomProvider({
        getToken: () =>
          Promise.reject(
            new Error(
              'App Check debug mode only — configure VITE_RECAPTCHA_ENTERPRISE_SITE_KEY for production attestation.',
            ),
          ),
      })
    } else if (!isDevBuild) {
      // 2. PRODUCTION ENTERPRISE BRANCH (never enables debug mode)
      if (isAutomatedTest) {
        state.app = app
        state.appCheck = null
        state.initialized = true
        state.providerType = 'none'
        state.diagnosticReason = 'automated_test'
        return null
      }

      if (projectId !== EXPECTED_FIREBASE_PROJECT_ID) {
        state.app = app
        state.appCheck = null
        state.initialized = true
        state.providerType = 'none'
        state.diagnosticReason = 'invalid_project'
        warnOnce(state, 'App Check disabled: unexpected Firebase project ID.')
        return null
      }

      if (!APPROVED_PRODUCTION_HOSTNAMES.has(hostname)) {
        state.app = app
        state.appCheck = null
        state.initialized = true
        state.providerType = 'none'
        state.diagnosticReason = 'invalid_hostname'
        warnOnce(state, 'App Check disabled: hostname is not an approved Awarely production domain.')
        return null
      }

      if (!enterpriseSiteKey) {
        state.app = app
        state.appCheck = null
        state.initialized = true
        state.providerType = 'none'
        state.diagnosticReason = 'missing_enterprise_key'
        warnOnce(
          state,
          'App Check disabled: VITE_RECAPTCHA_ENTERPRISE_SITE_KEY is not configured.',
        )
        return null
      }

      providerType = 'enterprise'
      provider = new ReCaptchaEnterpriseProvider(enterpriseSiteKey)
    } else {
      // Dev build on non-localhost host (e.g., LAN IP) or automated test: never enable debug mode
      state.app = app
      state.appCheck = null
      state.initialized = true
      state.debugModeActive = false
      state.providerType = 'none'
      state.diagnosticReason = isAutomatedTest ? 'automated_test' : 'non_localhost_dev'
      return null
    }

    const appCheckInstance = initializeAppCheck(app, {
      provider,
      isTokenAutoRefreshEnabled: true,
    })

    state.app = app
    state.appCheck = appCheckInstance
    state.initialized = true
    state.debugModeActive = debugModeEnabled
    state.providerType = providerType
    state.diagnosticReason = null

    return appCheckInstance
  } catch (err) {
    state.app = app
    state.appCheck = null
    state.initialized = true
    state.debugModeActive = false
    state.providerType = 'none'
    state.diagnosticReason = 'init_error'
    warnOnce(
      state,
      `App Check initialization failed gracefully: ${
        err instanceof Error ? err.message : 'unknown error'
      }`,
    )
    return null
  }
}

export function getAppCheckInstance(): AppCheck | null {
  return getSingletonState().appCheck
}

/**
 * Returns non-sensitive App Check status metadata (never includes any token).
 */
export function getAppCheckDiagnosticStatus(): AppCheckDiagnosticStatus {
  const state = getSingletonState()
  return {
    firebaseInitialized: state.app !== null,
    projectId: state.app?.options?.projectId ?? null,
    appCheckInitialized: state.appCheck !== null,
    debugModeActive: state.debugModeActive,
    providerType: state.providerType,
    diagnosticReason: state.diagnosticReason,
  }
}

/**
 * Test-only reset helper for isolating singleton state between unit test cases.
 * Does not affect production behavior or registered tokens.
 */
export function __resetAppCheckStateForTests(): void {
  const holder = globalThis as Record<symbol, AppCheckSingletonState | undefined>
  delete holder[APP_CHECK_STATE_SYMBOL]
}
