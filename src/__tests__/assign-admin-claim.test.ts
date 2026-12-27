import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const req = createRequire(import.meta.url)
const assignAdmin = req('../../scripts/assign-admin-claim.cjs')

describe('Phase 9E.2: Secure Interactive Admin Claim Assignment Safeguards', () => {
  const validUser = {
    uid: 'mock-uid-1234',
    emailVerified: true,
    disabled: false,
    providerData: [{ providerId: 'password' }],
    customClaims: {},
  }

  it('defaults to dry-run, accepts --apply, and rejects positional email/UID arguments', () => {
    expect(assignAdmin.parseCliArgs(['node', 'script'])).toEqual({ mode: 'dry-run' })
    expect(assignAdmin.parseCliArgs(['node', 'script', '--dry-run'])).toEqual({ mode: 'dry-run' })
    expect(assignAdmin.parseCliArgs(['node', 'script', '--apply'])).toEqual({ mode: 'apply' })

    expect(() =>
      assignAdmin.parseCliArgs(['node', 'script', 'admin@example.com']),
    ).toThrow(/Never pass emails, UIDs/)
    expect(() =>
      assignAdmin.parseCliArgs(['node', 'script', '--apply', 'some-uid']),
    ).toThrow(/Never pass emails, UIDs/)
  })

  it('aborts when Auth or Firestore emulator environment variables are set', () => {
    expect(() => assignAdmin.assertNoEmulatorEnv({})).not.toThrow()
    expect(() =>
      assignAdmin.assertNoEmulatorEnv({ FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099' }),
    ).toThrow(/FIREBASE_AUTH_EMULATOR_HOST/)
    expect(() =>
      assignAdmin.assertNoEmulatorEnv({ FIRESTORE_EMULATOR_HOST: 'localhost:8080' }),
    ).toThrow(/FIRESTORE_EMULATOR_HOST/)
  })

  it('verifies .firebaserc targets awarely-safety exclusively', () => {
    const os = req('node:os')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awarely-rc-'))
    try {
      fs.writeFileSync(
        path.join(tmpDir, '.firebaserc'),
        JSON.stringify({ projects: { default: 'awarely-safety' } }),
      )
      expect(() => assignAdmin.assertProjectBinding(tmpDir)).not.toThrow()

      fs.writeFileSync(
        path.join(tmpDir, '.firebaserc'),
        JSON.stringify({ projects: { default: 'other-project' } }),
      )
      expect(() => assignAdmin.assertProjectBinding(tmpDir)).toThrow(/awarely-safety/)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('approves verified, active, non-anonymous user and preserves unrelated claims', () => {
    const res = assignAdmin.evaluateAdminClaimEligibility({
      ...validUser,
      customClaims: { tier: 'internal', region: 'in' },
    })
    expect(res.eligible).toBe(true)
    expect(res.mergedClaims).toEqual({
      tier: 'internal',
      region: 'in',
      role: 'admin',
    })
    expect(res.existingClaimKeys).toEqual(['tier', 'region'])
  })

  it('rejects disabled, anonymous, unverified, dev, duplicate-admin, and unexpected privileged accounts', () => {
    expect(
      assignAdmin.evaluateAdminClaimEligibility({ ...validUser, disabled: true }).eligible,
    ).toBe(false)

    expect(
      assignAdmin.evaluateAdminClaimEligibility({ ...validUser, providerData: [] }).eligible,
    ).toBe(false)

    expect(
      assignAdmin.evaluateAdminClaimEligibility({ ...validUser, emailVerified: false }).eligible,
    ).toBe(false)

    expect(
      assignAdmin.evaluateAdminClaimEligibility({
        ...validUser,
        customClaims: { role: 'dev' },
      }),
    ).toMatchObject({ eligible: false, reason: expect.stringContaining('developer account') })

    expect(
      assignAdmin.evaluateAdminClaimEligibility({
        ...validUser,
        customClaims: { role: 'admin' },
      }),
    ).toMatchObject({ eligible: false, reason: expect.stringContaining('duplicate assignment') })

    expect(
      assignAdmin.evaluateAdminClaimEligibility({
        ...validUser,
        customClaims: { role: 'superadmin' },
      }).eligible,
    ).toBe(false)

    expect(
      assignAdmin.evaluateAdminClaimEligibility({
        ...validUser,
        customClaims: { isAdmin: true },
      }).eligible,
    ).toBe(false)
  })

  it('computes aggregate role counts without exposing identities', async () => {
    const mockAuth = {
      listUsers: vi
        .fn()
        .mockResolvedValueOnce({
          users: [
            { customClaims: { role: 'admin' } },
            { customClaims: { role: 'dev' } },
            { customClaims: {} },
          ],
          pageToken: 'page2',
        })
        .mockResolvedValueOnce({
          users: [{ customClaims: { role: 'user' } }, {}],
          pageToken: undefined,
        }),
    }

    const counts = await assignAdmin.computeAggregateRoleCounts(mockAuth)
    expect(counts).toEqual({ totalUsers: 5, adminCount: 1, devCount: 1 })
  })

  it('never writes to Firestore, never invokes setUserRole, and never prints email/UID', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../scripts/assign-admin-claim.cjs'),
      'utf8',
    )
    expect(src).not.toContain('getFirestore')
    expect(src).not.toContain('setUserRole')
    expect(src).not.toMatch(/console\.(log|error)\([^)]*\b(email|uid)\b/i)
  })
})
