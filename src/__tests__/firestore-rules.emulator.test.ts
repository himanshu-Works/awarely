import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  collection,
  query,
  where,
  getDocs,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore'

const DEMO_PROJECT_ID = 'demo-awarely-9a'
const RULES_PATH = resolve(process.cwd(), 'firestore.rules')

// Safety guard: abort immediately if emulator is not configured locally
const EMULATOR_HOST_RAW = process.env.FIRESTORE_EMULATOR_HOST
if (!EMULATOR_HOST_RAW) {
  throw new Error(
    'FIRESTORE_EMULATOR_HOST is not set. Run via: firebase.cmd emulators:exec --only firestore --project demo-awarely-9a "npm.cmd run test:rules"',
  )
}
const [EMU_HOST, EMU_PORT_STR] = EMULATOR_HOST_RAW.split(':')
const EMU_PORT = Number(EMU_PORT_STR)
if (!['127.0.0.1', 'localhost'].includes(EMU_HOST) || !Number.isInteger(EMU_PORT)) {
  throw new Error(`Refusing non-local emulator host: ${EMULATOR_HOST_RAW}`)
}
if (DEMO_PROJECT_ID.includes('awarely-safety')) {
  throw new Error('Refusing to run emulator tests against production project ID.')
}

const opaqueId = (n: number) => `r_${n.toString(16).padStart(32, '0')}`

function buildValidPrivateReport(id: string, reporterUid: string, overrides: Record<string, any> = {}) {
  return {
    id,
    areaId: 'area-in-delhi-cp',
    areaName: 'Connaught Place',
    reporterUid,
    reporterRef: 'usr_opaque123',
    isAnonymous: true,
    rating: 4,
    timeContext: 'evening',
    tags: ['Well-lit', 'High foot traffic'],
    note: 'Private contextual observation note.',
    photoUrl: null,
    createdAt: serverTimestamp(),
    submittedAt: serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + 90 * 86400000),
    moderationStatus: 'pending',
    weight: 1.0,
    platform: 'web',
    source: 'community',
    ...overrides,
  }
}

describe('Firestore Emulator Security Rules Suite (demo-awarely-9a)', () => {
  let testEnv: RulesTestEnvironment

  const registeredAuth = (uid: string, extraClaims: Record<string, any> = {}) =>
    testEnv.authenticatedContext(uid, {
      firebase: { sign_in_provider: 'password' },
      ...extraClaims,
    })

  const anonymousAuth = (uid: string) =>
    testEnv.authenticatedContext(uid, {
      firebase: { sign_in_provider: 'anonymous' },
    })

  const adminAuth = (uid = 'admin-1') =>
    registeredAuth(uid, { role: 'admin' })

  const devAuth = (uid = 'dev-1') =>
    registeredAuth(uid, { role: 'dev' })

  async function seedPrivateReport(id: string, data: Record<string, any>) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'reports', id), data)
    })
  }

  async function seedPublicReport(id: string, data: Record<string, any>) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'publicReports', id), data)
    })
  }

  beforeAll(async () => {
    const rules = readFileSync(RULES_PATH, 'utf-8')
    testEnv = await initializeTestEnvironment({
      projectId: DEMO_PROJECT_ID,
      firestore: {
        rules,
        host: EMU_HOST,
        port: EMU_PORT,
      },
    })
  })

  beforeEach(async () => {
    await testEnv.clearFirestore()
  })

  afterAll(async () => {
    if (testEnv) await testEnv.cleanup()
  })

  it('1. rejects anonymous guest report submission', async () => {
    const id = opaqueId(1)
    const db = anonymousAuth('guest-1').firestore()
    await assertFails(
      setDoc(doc(db, 'reports', id), buildValidPrivateReport(id, 'guest-1')),
    )
  })

  it('2. allows valid registered-user pending report submission', async () => {
    const id = opaqueId(2)
    const db = registeredAuth('user-a').firestore()
    await assertSucceeds(
      setDoc(doc(db, 'reports', id), buildValidPrivateReport(id, 'user-a')),
    )
  })

  it('3. rejects invalid ratings (0, 6, non-integer)', async () => {
    const db = registeredAuth('user-a').firestore()
    await assertFails(
      setDoc(doc(db, 'reports', opaqueId(30)), buildValidPrivateReport(opaqueId(30), 'user-a', { rating: 0 })),
    )
    await assertFails(
      setDoc(doc(db, 'reports', opaqueId(31)), buildValidPrivateReport(opaqueId(31), 'user-a', { rating: 6 })),
    )
    await assertFails(
      setDoc(doc(db, 'reports', opaqueId(32)), buildValidPrivateReport(opaqueId(32), 'user-a', { rating: 3.5 })),
    )
  })

  it('4. rejects invalid observation tags (empty or >6)', async () => {
    const db = registeredAuth('user-a').firestore()
    await assertFails(
      setDoc(doc(db, 'reports', opaqueId(40)), buildValidPrivateReport(opaqueId(40), 'user-a', { tags: [] })),
    )
    await assertFails(
      setDoc(
        doc(db, 'reports', opaqueId(41)),
        buildValidPrivateReport(opaqueId(41), 'user-a', {
          tags: [
            'Poor lighting',
            'Crowded',
            'Isolated',
            'Road blocked',
            'Accident reported',
            'Police presence',
            'Well-lit',
          ],
        }),
      ),
    )
  })

  it('5. rejects notes longer than 280 characters', async () => {
    const id = opaqueId(5)
    const db = registeredAuth('user-a').firestore()
    await assertFails(
      setDoc(
        doc(db, 'reports', id),
        buildValidPrivateReport(id, 'user-a', { note: 'x'.repeat(281) }),
      ),
    )
  })

  it('6. rejects reporter identity impersonation', async () => {
    const id = opaqueId(6)
    const db = registeredAuth('user-a').firestore()
    await assertFails(
      setDoc(doc(db, 'reports', id), buildValidPrivateReport(id, 'user-b')),
    )
  })

  it('7. rejects unauthorized moderation and self-approval by ordinary user', async () => {
    const id1 = opaqueId(70)
    const id2 = opaqueId(71)
    const db = registeredAuth('user-a').firestore()
    await assertFails(
      setDoc(
        doc(db, 'reports', id1),
        buildValidPrivateReport(id1, 'user-a', { moderationStatus: 'approved' }),
      ),
    )
    await seedPrivateReport(id2, {
      ...buildValidPrivateReport(id2, 'user-a'),
      createdAt: Timestamp.now(),
      submittedAt: Timestamp.now(),
    })
    await assertFails(
      updateDoc(doc(db, 'reports', id2), { moderationStatus: 'approved' }),
    )
  })

  it('8. allows administrator atomic approval creating sanitized public report', async () => {
    const id = opaqueId(8)
    const createdAt = Timestamp.now()
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a'),
      createdAt,
      submittedAt: createdAt,
    })

    const db = adminAuth().firestore()
    const batch = writeBatch(db)
    batch.update(doc(db, 'reports', id), {
      moderationStatus: 'approved',
      moderationReason: null,
      moderatedAt: serverTimestamp(),
    })
    batch.set(doc(db, 'publicReports', id), {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Well-lit', 'High foot traffic'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
    })
    await assertSucceeds(batch.commit())
  })

  it('9. allows administrator rejection without creating a public report', async () => {
    const id = opaqueId(9)
    const createdAt = Timestamp.now()
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a'),
      createdAt,
      submittedAt: createdAt,
    })

    const db = adminAuth().firestore()
    await assertSucceeds(
      updateDoc(doc(db, 'reports', id), {
        moderationStatus: 'rejected',
        moderationReason: 'Insufficient veracity',
        moderatedAt: serverTimestamp(),
      }),
    )
  })

  it('10. allows unauthenticated public access to sanitized publicReports', async () => {
    const id = opaqueId(10)
    await seedPublicReport(id, {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Well-lit'],
      timeContext: 'day',
      createdAt: Timestamp.now(),
      moderationStatus: 'approved',
    })

    const unauthDb = testEnv.unauthenticatedContext().firestore()
    const snap = await assertSucceeds(getDoc(doc(unauthDb, 'publicReports', id)))
    expect(snap.data()?.rating).toBe(4)
  })

  it('11. denies public and cross-user access to pending/rejected private reports', async () => {
    const id = opaqueId(11)
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a'),
      createdAt: Timestamp.now(),
      submittedAt: Timestamp.now(),
    })

    const unauthDb = testEnv.unauthenticatedContext().firestore()
    const anonDb = anonymousAuth('guest-1').firestore()
    await assertFails(getDoc(doc(unauthDb, 'reports', id)))
    await assertFails(getDoc(doc(anonDb, 'reports', id)))
  })

  it('12. keeps approved private reports confidential from public and other users', async () => {
    const id = opaqueId(12)
    const createdAt = Timestamp.now()
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a', { moderationStatus: 'approved' }),
      createdAt,
      submittedAt: createdAt,
    })

    const unauthDb = testEnv.unauthenticatedContext().firestore()
    const otherDb = registeredAuth('user-b').firestore()
    const ownerDb = registeredAuth('user-a').firestore()
    const adminDb = adminAuth().firestore()

    await assertFails(getDoc(doc(unauthDb, 'reports', id)))
    await assertFails(getDoc(doc(otherDb, 'reports', id)))
    await assertSucceeds(getDoc(doc(ownerDb, 'reports', id)))
    await assertSucceeds(getDoc(doc(adminDb, 'reports', id)))
  })

  it('13. rejects unauthorized role modifications on user profiles', async () => {
    const userDb = registeredAuth('user-a').firestore()
    await assertFails(
      setDoc(doc(userDb, 'users', 'user-a'), { role: 'admin', displayName: 'Attacker' }),
    )
    await assertSucceeds(
      setDoc(doc(userDb, 'users', 'user-a'), { role: 'user', displayName: 'Legit User' }),
    )
    await assertFails(
      updateDoc(doc(userDb, 'users', 'user-a'), { role: 'admin' }),
    )
    await assertFails(
      updateDoc(doc(userDb, 'users', 'user-a'), { isAdmin: true }),
    )
  })

  it('14. rejects unauthorized score modifications on areas and score injection in reports', async () => {
    const userDb = registeredAuth('user-a').firestore()
    await assertFails(
      setDoc(doc(userDb, 'areas', 'area-in-delhi-cp'), { overallScore: 100, reportCount: 999 }),
    )
    const id = opaqueId(14)
    await assertFails(
      setDoc(
        doc(userDb, 'reports', id),
        buildValidPrivateReport(id, 'user-a', { overallScore: 100 }),
      ),
    )
  })

  it('15. rejects GPS, route, and tracking fields in reports and tracking collections', async () => {
    const userDb = registeredAuth('user-a').firestore()
    await assertFails(
      setDoc(
        doc(userDb, 'reports', opaqueId(150)),
        buildValidPrivateReport(opaqueId(150), 'user-a', { exactCoordinates: { lat: 26.8, lng: 80.9 } }),
      ),
    )
    await assertFails(
      setDoc(
        doc(userDb, 'reports', opaqueId(151)),
        buildValidPrivateReport(opaqueId(151), 'user-a', { latitude: 26.8, longitude: 80.9 }),
      ),
    )
    await assertFails(setDoc(doc(userDb, 'gpsTrails', 't1'), { points: [] }))
    await assertFails(setDoc(doc(userDb, 'locationHistory', 'h1'), { points: [] }))
  })

  it('16. prevents duplicate approval and public report overwrite', async () => {
    const id = opaqueId(16)
    const createdAt = Timestamp.now()
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a', { moderationStatus: 'approved' }),
      createdAt,
      submittedAt: createdAt,
    })
    await seedPublicReport(id, {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Well-lit', 'High foot traffic'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
    })

    const adminDb = adminAuth().firestore()
    await assertFails(
      updateDoc(doc(adminDb, 'reports', id), { moderationStatus: 'approved' }),
    )
    await assertFails(
      setDoc(doc(adminDb, 'publicReports', id), {
        areaId: 'area-in-delhi-cp',
        rating: 4,
        tags: ['Well-lit', 'High foot traffic'],
        timeContext: 'evening',
        createdAt,
        moderationStatus: 'approved',
      }),
    )
  })

  it('17. isolates demo reports and prevents publishing them to publicReports', async () => {
    const id = opaqueId(17)
    const createdAt = Timestamp.now()
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a', { isDemo: true, source: 'demo' }),
      createdAt,
      submittedAt: createdAt,
    })

    const adminDb = adminAuth().firestore()
    const batch = writeBatch(adminDb)
    batch.update(doc(adminDb, 'reports', id), { moderationStatus: 'approved' })
    batch.set(doc(adminDb, 'publicReports', id), {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Well-lit', 'High foot traffic'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
    })
    await assertFails(batch.commit())
  })

  it('18. supports atomic revocation of previously approved report', async () => {
    const id = opaqueId(18)
    const createdAt = Timestamp.now()
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a', { moderationStatus: 'approved' }),
      createdAt,
      submittedAt: createdAt,
    })
    await seedPublicReport(id, {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Well-lit', 'High foot traffic'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
    })

    const adminDb = adminAuth().firestore()
    const batch = writeBatch(adminDb)
    batch.update(doc(adminDb, 'reports', id), {
      moderationStatus: 'rejected',
      moderationReason: 'Withdrawn after review',
      moderatedAt: serverTimestamp(),
    })
    batch.delete(doc(adminDb, 'publicReports', id))
    await assertSucceeds(batch.commit())

    const unauthDb = testEnv.unauthenticatedContext().firestore()
    const pubSnap = await getDoc(doc(unauthDb, 'publicReports', id))
    expect(pubSnap.exists()).toBe(false)
  })

  it('19. enforces atomic moderation consistency (non-batched approval/revocation fails)', async () => {
    const id = opaqueId(19)
    const createdAt = Timestamp.now()
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a'),
      createdAt,
      submittedAt: createdAt,
    })

    const adminDb = adminAuth().firestore()
    await assertFails(
      updateDoc(doc(adminDb, 'reports', id), { moderationStatus: 'approved' }),
    )

    const approveBatch = writeBatch(adminDb)
    approveBatch.update(doc(adminDb, 'reports', id), { moderationStatus: 'approved' })
    approveBatch.set(doc(adminDb, 'publicReports', id), {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Well-lit', 'High foot traffic'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
    })
    await assertSucceeds(approveBatch.commit())

    await assertFails(
      updateDoc(doc(adminDb, 'reports', id), { moderationStatus: 'rejected' }),
    )
  })

  it('20. enforces strict public report field allowlist and exact match with private report', async () => {
    const id = opaqueId(20)
    const createdAt = Timestamp.now()
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a'),
      createdAt,
      submittedAt: createdAt,
    })

    const adminDb = adminAuth().firestore()
    const badExtraBatch = writeBatch(adminDb)
    badExtraBatch.update(doc(adminDb, 'reports', id), { moderationStatus: 'approved' })
    badExtraBatch.set(doc(adminDb, 'publicReports', id), {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Well-lit', 'High foot traffic'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
      reporterUid: 'user-a',
    })
    await assertFails(badExtraBatch.commit())

    const badMismatchBatch = writeBatch(adminDb)
    badMismatchBatch.update(doc(adminDb, 'reports', id), { moderationStatus: 'approved' })
    badMismatchBatch.set(doc(adminDb, 'publicReports', id), {
      areaId: 'area-in-delhi-cp',
      rating: 1,
      tags: ['Well-lit', 'High foot traffic'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
    })
    await assertFails(badMismatchBatch.commit())
  })

  it('21. allows owner-only private report queries', async () => {
    const id = opaqueId(21)
    const createdAt = Timestamp.now()
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a'),
      createdAt,
      submittedAt: createdAt,
    })

    const ownerDb = registeredAuth('user-a').firestore()
    const q = query(collection(ownerDb, 'reports'), where('reporterUid', '==', 'user-a'))
    const snap = await assertSucceeds(getDocs(q))
    expect(snap.size).toBe(1)
  })

  it('22. denies cross-user private report queries', async () => {
    const id = opaqueId(22)
    const createdAt = Timestamp.now()
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a'),
      createdAt,
      submittedAt: createdAt,
    })

    const otherDb = registeredAuth('user-b').firestore()
    const q = query(collection(otherDb, 'reports'), where('reporterUid', '==', 'user-a'))
    await assertFails(getDocs(q))
  })

  it('23. denies developer role administrative privileges (dev != admin)', async () => {
    const id = opaqueId(23)
    const createdAt = Timestamp.now()
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a'),
      createdAt,
      submittedAt: createdAt,
    })

    const dDb = devAuth().firestore()
    await assertFails(getDoc(doc(dDb, 'reports', id)))
    await assertFails(updateDoc(doc(dDb, 'reports', id), { moderationStatus: 'approved' }))
    await assertFails(setDoc(doc(dDb, 'areas', 'area-in-delhi-cp'), { overallScore: 50 }))
    await assertFails(getDoc(doc(dDb, 'adminAuditLogs', 'log-1')))
  })

  it('24. prevents orphaned public reports on create and delete', async () => {
    const createdAt = Timestamp.now()
    const adminDb = adminAuth().firestore()

    await assertFails(
      setDoc(doc(adminDb, 'publicReports', opaqueId(240)), {
        areaId: 'area-in-delhi-cp',
        rating: 4,
        tags: ['Well-lit'],
        timeContext: 'day',
        createdAt,
        moderationStatus: 'approved',
      }),
    )

    const id = opaqueId(241)
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'user-a', { moderationStatus: 'approved' }),
      createdAt,
      submittedAt: createdAt,
    })
    await seedPublicReport(id, {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Well-lit', 'High foot traffic'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
    })

    await assertFails(deleteDoc(doc(adminDb, 'reports', id)))
    await assertFails(deleteDoc(doc(adminDb, 'publicReports', id)))

    const delBatch = writeBatch(adminDb)
    delBatch.delete(doc(adminDb, 'reports', id))
    delBatch.delete(doc(adminDb, 'publicReports', id))
    await assertSucceeds(delBatch.commit())
  })

  it('25. executes full end-to-end report lifecycle securely', async () => {
    const id = opaqueId(25)
    const ownerDb = registeredAuth('user-a').firestore()
    const unauthDb = testEnv.unauthenticatedContext().firestore()
    const adminDb = adminAuth().firestore()

    await assertSucceeds(
      setDoc(doc(ownerDb, 'reports', id), buildValidPrivateReport(id, 'user-a')),
    )
    await assertFails(getDoc(doc(unauthDb, 'reports', id)))
    expect((await getDoc(doc(unauthDb, 'publicReports', id))).exists()).toBe(false)

    const privSnap = await assertSucceeds(getDoc(doc(adminDb, 'reports', id)))
    const privData = privSnap.data()!

    const approveBatch = writeBatch(adminDb)
    approveBatch.update(doc(adminDb, 'reports', id), {
      moderationStatus: 'approved',
      moderationReason: null,
      moderatedAt: serverTimestamp(),
    })
    approveBatch.set(doc(adminDb, 'publicReports', id), {
      areaId: privData.areaId,
      rating: privData.rating,
      tags: privData.tags,
      timeContext: privData.timeContext,
      createdAt: privData.createdAt,
      moderationStatus: 'approved',
    })
    await assertSucceeds(approveBatch.commit())

    const pubSnap = await assertSucceeds(getDoc(doc(unauthDb, 'publicReports', id)))
    expect(Object.keys(pubSnap.data()!).sort()).toEqual([
      'areaId',
      'createdAt',
      'moderationStatus',
      'rating',
      'tags',
      'timeContext',
    ])
    await assertFails(getDoc(doc(unauthDb, 'reports', id)))

    const revokeBatch = writeBatch(adminDb)
    revokeBatch.update(doc(adminDb, 'reports', id), {
      moderationStatus: 'rejected',
      moderationReason: 'Revoked on re-review',
      moderatedAt: serverTimestamp(),
    })
    revokeBatch.delete(doc(adminDb, 'publicReports', id))
    await assertSucceeds(revokeBatch.commit())

    expect((await getDoc(doc(unauthDb, 'publicReports', id))).exists()).toBe(false)
    const ownerAfter = await assertSucceeds(getDoc(doc(ownerDb, 'reports', id)))
    expect(ownerAfter.data()?.moderationStatus).toBe('rejected')
  })

  it('26. rejects duplicate, arbitrary, and non-string observation tags in reports and publicReports', async () => {
    const userDb = registeredAuth('user-a').firestore()
    await assertFails(
      setDoc(
        doc(userDb, 'reports', opaqueId(260)),
        buildValidPrivateReport(opaqueId(260), 'user-a', { tags: ['Well-lit', 'Well-lit'] }),
      ),
    )
    await assertFails(
      setDoc(
        doc(userDb, 'reports', opaqueId(261)),
        buildValidPrivateReport(opaqueId(261), 'user-a', { tags: ['Arbitrary custom tag'] }),
      ),
    )
    await assertFails(
      setDoc(
        doc(userDb, 'reports', opaqueId(262)),
        buildValidPrivateReport(opaqueId(262), 'user-a', { tags: [123] }),
      ),
    )

    // Even admin cannot publish non-canonical tags to publicReports
    const pubId = opaqueId(263)
    const createdAt = Timestamp.now()
    await seedPrivateReport(pubId, {
      ...buildValidPrivateReport(pubId, 'user-a', { tags: ['Invalid seeded tag'] }),
      createdAt,
      submittedAt: createdAt,
    })
    const adminDb = adminAuth().firestore()
    const badBatch = writeBatch(adminDb)
    badBatch.update(doc(adminDb, 'reports', pubId), { moderationStatus: 'approved' })
    badBatch.set(doc(adminDb, 'publicReports', pubId), {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Invalid seeded tag'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
    })
    await assertFails(badBatch.commit())
  })

  it('27. rejects non-opaque or UID-embedded report document IDs', async () => {
    const userDb = registeredAuth('user-a').firestore()
    await assertFails(
      setDoc(
        doc(userDb, 'reports', 'rep-user-a-12345'),
        buildValidPrivateReport('rep-user-a-12345', 'user-a'),
      ),
    )
    await assertFails(
      setDoc(
        doc(userDb, 'reports', 'r_short'),
        buildValidPrivateReport('r_short', 'user-a'),
      ),
    )
    // Mismatched doc ID vs payload `id` field
    await assertFails(
      setDoc(
        doc(userDb, 'reports', opaqueId(270)),
        buildValidPrivateReport(opaqueId(271), 'user-a'),
      ),
    )
  })

  it('28. prevents administrator self-approval when admin is the report author', async () => {
    const id = opaqueId(28)
    const createdAt = Timestamp.now()
    await seedPrivateReport(id, {
      ...buildValidPrivateReport(id, 'admin-1'),
      createdAt,
      submittedAt: createdAt,
    })

    const sameAdminDb = adminAuth('admin-1').firestore()
    const selfBatch = writeBatch(sameAdminDb)
    selfBatch.update(doc(sameAdminDb, 'reports', id), { moderationStatus: 'approved' })
    selfBatch.set(doc(sameAdminDb, 'publicReports', id), {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Well-lit', 'High foot traffic'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
    })
    await assertFails(selfBatch.commit())

    // Different admin CAN approve it
    const otherAdminDb = adminAuth('admin-2').firestore()
    const otherBatch = writeBatch(otherAdminDb)
    otherBatch.update(doc(otherAdminDb, 'reports', id), { moderationStatus: 'approved' })
    otherBatch.set(doc(otherAdminDb, 'publicReports', id), {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Well-lit', 'High foot traffic'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
    })
    await assertSucceeds(otherBatch.commit())
  })

  it('29. allows reapproval of rejected report by another admin but blocks archived reapproval', async () => {
    const rejId = opaqueId(290)
    const archId = opaqueId(291)
    const createdAt = Timestamp.now()

    await seedPrivateReport(rejId, {
      ...buildValidPrivateReport(rejId, 'user-a', { moderationStatus: 'rejected' }),
      createdAt,
      submittedAt: createdAt,
    })
    await seedPrivateReport(archId, {
      ...buildValidPrivateReport(archId, 'user-a', { moderationStatus: 'archived' }),
      createdAt,
      submittedAt: createdAt,
    })

    const adminDb = adminAuth().firestore()
    const rejBatch = writeBatch(adminDb)
    rejBatch.update(doc(adminDb, 'reports', rejId), { moderationStatus: 'approved' })
    rejBatch.set(doc(adminDb, 'publicReports', rejId), {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Well-lit', 'High foot traffic'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
    })
    await assertSucceeds(rejBatch.commit())

    const archBatch = writeBatch(adminDb)
    archBatch.update(doc(adminDb, 'reports', archId), { moderationStatus: 'approved' })
    archBatch.set(doc(adminDb, 'publicReports', archId), {
      areaId: 'area-in-delhi-cp',
      rating: 4,
      tags: ['Well-lit', 'High foot traffic'],
      timeContext: 'evening',
      createdAt,
      moderationStatus: 'approved',
    })
    await assertFails(archBatch.commit())
  })
})
