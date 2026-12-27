import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { FirebaseApp } from 'firebase/app'

const mocks = vi.hoisted(() => ({
  initializeAppCheck: vi.fn(),
  reCaptchaEnterpriseProviderCtor: vi.fn(),
  customProviderCtor: vi.fn(),
  isFirebaseConfigured: true,
}))

vi.mock('firebase/app-check', () => ({
  initializeAppCheck: mocks.initializeAppCheck,
  ReCaptchaEnterpriseProvider: vi.fn().mockImplementation(
    function (this: { siteKey: string }, siteKey: string) {
      mocks.reCaptchaEnterpriseProviderCtor(siteKey)
      this.siteKey = siteKey
    },
  ),
  CustomProvider: vi.fn().mockImplementation(function (this: { opts: unknown }, opts: unknown) {
    mocks.customProviderCtor(opts)
    this.opts = opts
  }),
}))

vi.mock('@/config/firebase.config', () => ({
  get isFirebaseConfigured() {
    return mocks.isFirebaseConfigured
  },
}))

import {
  __resetAppCheckStateForTests,
  getAppCheckDiagnosticStatus,
  getAppCheckInstance,
  initAppCheck,
  shouldEnableAppCheckDebugMode,
} from '@/firebase/app-check'

const fakeApp = {
  name: '[DEFAULT]',
  options: { projectId: 'awarely-safety' },
} as unknown as FirebaseApp
const fakeAppCheck = { app: fakeApp }

describe('Phase 9D.5: Firebase App Check Enterprise & Environment Separation', () => {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  const originalSelf = globalThis.self

  function stubBrowser(hostname: string) {
    const mockSelf: Record<string, unknown> = {}
    Object.defineProperty(globalThis, 'window', {
      value: { location: { hostname } },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'document', {
      value: {},
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'self', {
      value: mockSelf,
      configurable: true,
      writable: true,
    })
    return mockSelf
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    __resetAppCheckStateForTests()
    mocks.isFirebaseConfigured = true
    mocks.initializeAppCheck.mockReturnValue(fakeAppCheck)
    delete (globalThis as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'document', {
      value: originalDocument,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'self', {
      value: originalSelf,
      configurable: true,
      writable: true,
    })
    delete (globalThis as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN
  })

  describe('shouldEnableAppCheckDebugMode predicate', () => {
    it('enables debug mode strictly for dev + browser + localhost/127.0.0.1 + non-test', () => {
      for (const host of ['localhost', '127.0.0.1']) {
        expect(
          shouldEnableAppCheckDebugMode({
            isDev: true,
            mode: 'development',
            isBrowser: true,
            hostname: host,
            isAutomatedTest: false,
          }),
        ).toBe(true)
      }
    })

    it('rejects debug mode in production, non-localhost hosts, LAN IPs, non-browser, and tests', () => {
      expect(
        shouldEnableAppCheckDebugMode({
          isDev: false,
          mode: 'production',
          isBrowser: true,
          hostname: 'localhost',
          isAutomatedTest: false,
        }),
      ).toBe(false)

      for (const hostname of [
        'awarely-safety.web.app',
        'awarely-safety.firebaseapp.com',
        '192.168.1.10',
        'example.com',
        'localhost.evil.com',
        '',
      ]) {
        expect(
          shouldEnableAppCheckDebugMode({
            isDev: true,
            mode: 'development',
            isBrowser: true,
            hostname,
            isAutomatedTest: false,
          }),
        ).toBe(false)
      }

      expect(
        shouldEnableAppCheckDebugMode({
          isDev: true,
          mode: 'development',
          isBrowser: false,
          hostname: 'localhost',
          isAutomatedTest: false,
        }),
      ).toBe(false)

      expect(
        shouldEnableAppCheckDebugMode({
          isDev: true,
          mode: 'test',
          isBrowser: true,
          hostname: 'localhost',
        }),
      ).toBe(false)
    })
  })

  describe('Enterprise provider selection & environment separation', () => {
    it('selects ReCaptchaEnterpriseProvider for approved production hostnames without debug mode', () => {
      for (const host of ['awarely-safety.web.app', 'awarely-safety.firebaseapp.com']) {
        vi.clearAllMocks()
        __resetAppCheckStateForTests()
        const mockSelf = stubBrowser(host)

        const result = initAppCheck(fakeApp, {
          isDev: false,
          mode: 'production',
          isBrowser: true,
          hostname: host,
          isAutomatedTest: false,
          enterpriseSiteKey: 'enterprise-test-site-key',
        })

        expect(result).toBe(fakeAppCheck)
        expect(mockSelf.FIREBASE_APPCHECK_DEBUG_TOKEN).toBeUndefined()
        expect(mocks.reCaptchaEnterpriseProviderCtor).toHaveBeenCalledWith(
          'enterprise-test-site-key',
        )
        expect(mocks.customProviderCtor).not.toHaveBeenCalled()
        expect(mocks.initializeAppCheck).toHaveBeenCalledWith(fakeApp, {
          provider: expect.anything(),
          isTokenAutoRefreshEnabled: true,
        })
        expect(getAppCheckDiagnosticStatus()).toMatchObject({
          appCheckInitialized: true,
          debugModeActive: false,
          providerType: 'enterprise',
          diagnosticReason: null,
        })
      }
    })

    it('disables App Check gracefully when Enterprise key is missing in production', () => {
      const mockSelf = stubBrowser('awarely-safety.web.app')
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      const res = initAppCheck(fakeApp, {
        isDev: false,
        mode: 'production',
        isBrowser: true,
        hostname: 'awarely-safety.web.app',
        isAutomatedTest: false,
        enterpriseSiteKey: '',
      })

      expect(res).toBeNull()
      expect(mockSelf.FIREBASE_APPCHECK_DEBUG_TOKEN).toBeUndefined()
      expect(mocks.initializeAppCheck).not.toHaveBeenCalled()
      expect(getAppCheckDiagnosticStatus().diagnosticReason).toBe('missing_enterprise_key')
      expect(warnSpy).toHaveBeenCalledTimes(1)
    })

    it('rejects unapproved production hostnames and mismatched project IDs', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      stubBrowser('unapproved.example.com')

      expect(
        initAppCheck(fakeApp, {
          isDev: false,
          mode: 'production',
          isBrowser: true,
          hostname: 'unapproved.example.com',
          isAutomatedTest: false,
          enterpriseSiteKey: 'enterprise-test-site-key',
        }),
      ).toBeNull()
      expect(getAppCheckDiagnosticStatus().diagnosticReason).toBe('invalid_hostname')

      __resetAppCheckStateForTests()
      stubBrowser('awarely-safety.web.app')
      const wrongApp = {
        name: '[DEFAULT]',
        options: { projectId: 'other-project' },
      } as unknown as FirebaseApp
      expect(
        initAppCheck(wrongApp, {
          isDev: false,
          mode: 'production',
          isBrowser: true,
          hostname: 'awarely-safety.web.app',
          isAutomatedTest: false,
          enterpriseSiteKey: 'enterprise-test-site-key',
        }),
      ).toBeNull()
      expect(getAppCheckDiagnosticStatus().diagnosticReason).toBe('invalid_project')
      expect(mocks.initializeAppCheck).not.toHaveBeenCalled()
      expect(warnSpy).toHaveBeenCalled()
    })

    it('preserves localhost debug mode and never uses Enterprise key on localhost dev', () => {
      const mockSelf = stubBrowser('localhost')

      let observedDebugToken: unknown = 'not-set'
      mocks.initializeAppCheck.mockImplementation(() => {
        observedDebugToken = mockSelf.FIREBASE_APPCHECK_DEBUG_TOKEN
        return fakeAppCheck
      })

      const result = initAppCheck(fakeApp, {
        isDev: true,
        mode: 'development',
        isBrowser: true,
        hostname: 'localhost',
        isAutomatedTest: false,
        enterpriseSiteKey: 'enterprise-test-site-key',
      })

      expect(result).toBe(fakeAppCheck)
      expect(observedDebugToken).toBe(true)
      expect(mocks.customProviderCtor).toHaveBeenCalledTimes(1)
      expect(mocks.reCaptchaEnterpriseProviderCtor).not.toHaveBeenCalled()
      expect(getAppCheckDiagnosticStatus()).toMatchObject({
        appCheckInitialized: true,
        debugModeActive: true,
        providerType: 'debug',
      })
    })

    it('never enables debug mode on LAN IP dev builds', () => {
      const mockSelf = stubBrowser('192.168.1.42')

      const res = initAppCheck(fakeApp, {
        isDev: true,
        mode: 'development',
        isBrowser: true,
        hostname: '192.168.1.42',
        isAutomatedTest: false,
      })

      expect(res).toBeNull()
      expect(mockSelf.FIREBASE_APPCHECK_DEBUG_TOKEN).toBeUndefined()
      expect(mocks.initializeAppCheck).not.toHaveBeenCalled()
      expect(getAppCheckDiagnosticStatus().diagnosticReason).toBe('non_localhost_dev')
    })

    it('initializes only once across repeated calls (Strict Mode & HMR)', () => {
      stubBrowser('awarely-safety.web.app')

      const first = initAppCheck(fakeApp, {
        isDev: false,
        mode: 'production',
        isBrowser: true,
        hostname: 'awarely-safety.web.app',
        isAutomatedTest: false,
        enterpriseSiteKey: 'enterprise-test-site-key',
      })
      const second = initAppCheck(fakeApp, {
        isDev: false,
        mode: 'production',
        isBrowser: true,
        hostname: 'awarely-safety.web.app',
        isAutomatedTest: false,
        enterpriseSiteKey: 'enterprise-test-site-key',
      })

      expect(first).toBe(fakeAppCheck)
      expect(second).toBe(fakeAppCheck)
      expect(getAppCheckInstance()).toBe(fakeAppCheck)
      expect(mocks.initializeAppCheck).toHaveBeenCalledTimes(1)
    })

    it('handles initializeAppCheck exceptions gracefully without crashing', () => {
      stubBrowser('awarely-safety.web.app')
      mocks.initializeAppCheck.mockImplementation(() => {
        throw new Error('IndexedDB unavailable')
      })
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      expect(() =>
        initAppCheck(fakeApp, {
          isDev: false,
          mode: 'production',
          isBrowser: true,
          hostname: 'awarely-safety.web.app',
          isAutomatedTest: false,
          enterpriseSiteKey: 'enterprise-test-site-key',
        }),
      ).not.toThrow()
      expect(getAppCheckInstance()).toBeNull()
      expect(getAppCheckDiagnosticStatus().diagnosticReason).toBe('init_error')
      expect(warnSpy).toHaveBeenCalledTimes(1)
    })

    it('returns null without initializing when Firebase is not configured', () => {
      stubBrowser('awarely-safety.web.app')
      mocks.isFirebaseConfigured = false

      expect(initAppCheck(fakeApp)).toBeNull()
      expect(mocks.initializeAppCheck).not.toHaveBeenCalled()
    })
  })

  describe('Static security invariants', () => {
    const appCheckSrc = fs.readFileSync(
      path.resolve(__dirname, '../firebase/app-check.ts'),
      'utf8',
    )
    const firebaseSrc = fs.readFileSync(
      path.resolve(__dirname, '../firebase/firebase.ts'),
      'utf8',
    )

    it('uses ReCaptchaEnterpriseProvider exclusively and never ReCaptchaV3Provider', () => {
      expect(appCheckSrc).toContain('ReCaptchaEnterpriseProvider')
      expect(appCheckSrc).toContain('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY')
      expect(appCheckSrc).not.toContain('ReCaptchaV3Provider')
    })

    it('never hardcodes any UUID debug token or Gemini API key', () => {
      const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
      expect(appCheckSrc).not.toMatch(uuidPattern)
      expect(firebaseSrc).not.toMatch(uuidPattern)
      expect(appCheckSrc).not.toContain('VITE_GEMINI')
      expect(firebaseSrc).not.toContain('VITE_GEMINI')
    })

    it('statically gates debug token activation behind import.meta.env.DEV', () => {
      expect(appCheckSrc).toContain('if (import.meta.env.DEV && shouldEnableAppCheckDebugMode(')
      expect(appCheckSrc).toContain('FIREBASE_APPCHECK_DEBUG_TOKEN = true')
    })

    it('initializes App Check before Auth, Firestore, Storage, and Functions', () => {
      const acIdx = firebaseSrc.indexOf('appCheck = initAppCheck(app)')
      expect(acIdx).toBeGreaterThan(-1)
      expect(acIdx).toBeLessThan(firebaseSrc.indexOf('auth = getAuth(app)'))
      expect(acIdx).toBeLessThan(firebaseSrc.indexOf('db = getFirestore(app)'))
      expect(acIdx).toBeLessThan(firebaseSrc.indexOf('storage = getStorage(app)'))
      expect(acIdx).toBeLessThan(firebaseSrc.indexOf("functions = getFunctions(app, 'us-central1')"))
    })
  })
})
