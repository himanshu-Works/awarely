/**
 * assign-admin-claim.cjs — Secure Interactive Admin Custom Claim Assignment
 *
 * Target project: awarely-safety (strictly hardcoded & verified; no Auth emulator)
 *
 * Usage (Windows PowerShell):
 *   Dry-run (default, read-only):
 *     node scripts/assign-admin-claim.cjs
 *     node scripts/assign-admin-claim.cjs --dry-run
 *
 *   Actual assignment (interactive confirmation required):
 *     node scripts/assign-admin-claim.cjs --apply
 *
 * Security invariants:
 * - Rejects ALL email/UID/positional command-line arguments (interactive stdin only).
 * - Never prints full emails, UIDs, credentials, or tokens.
 * - Rejects Auth/Firestore emulator environment variables.
 * - Default mode is strictly dry-run (zero mutations).
 * - Verifies account exists, emailVerified === true, not disabled, not anonymous.
 * - Rejects existing developer account (role === 'dev') and duplicate admin (role === 'admin').
 * - Rejects unexpected privileged claims.
 * - Preserves all unrelated existing custom claims when assigning { role: 'admin' }.
 * - Re-fetches and re-validates the account immediately before writing.
 * - Never modifies Firestore documents or invokes any Cloud Function.
 * - Verifies fresh account state and aggregate role counts after assignment.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { createRequire } = require('node:module');

const EXPECTED_PROJECT_ID = 'awarely-safety';
const UNEXPECTED_PRIVILEGED_KEYS = [
  'admin',
  'dev',
  'superadmin',
  'moderator',
  'owner',
  'isAdmin',
  'isDev',
];

function parseCliArgs(argv) {
  const args = argv.slice(2);
  let mode = 'dry-run';
  for (const arg of args) {
    if (arg === '--dry-run') {
      mode = 'dry-run';
    } else if (arg === '--apply') {
      mode = 'apply';
    } else {
      throw new Error(
        `Rejected argument "${arg.startsWith('--') ? arg : '<positional>' }". ` +
          'Never pass emails, UIDs, or extra flags on the command line. Use only --dry-run or --apply.',
      );
    }
  }
  return { mode };
}

function assertNoEmulatorEnv(env = process.env) {
  if (env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error('Aborted: FIREBASE_AUTH_EMULATOR_HOST is set. Refusing to target an Auth emulator.');
  }
  if (env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('Aborted: FIRESTORE_EMULATOR_HOST is set.');
  }
}

function assertProjectBinding(projectRoot = path.resolve(__dirname, '..')) {
  const rcPath = path.join(projectRoot, '.firebaserc');
  if (!fs.existsSync(rcPath)) {
    throw new Error('Aborted: .firebaserc not found. Expected project binding to awarely-safety.');
  }
  const rc = JSON.parse(fs.readFileSync(rcPath, 'utf8'));
  const defaultProj = rc && rc.projects && rc.projects.default;
  if (defaultProj !== EXPECTED_PROJECT_ID) {
    throw new Error(`Aborted: .firebaserc default project is not "${EXPECTED_PROJECT_ID}".`);
  }
}

function hasCompatibleAdcCredentials(env = process.env) {
  if (env.GOOGLE_APPLICATION_CREDENTIALS && fs.existsSync(env.GOOGLE_APPLICATION_CREDENTIALS)) {
    return { available: true, source: 'GOOGLE_APPLICATION_CREDENTIALS' };
  }
  const adcPath = path.join(
    env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
    'gcloud',
    'application_default_credentials.json',
  );
  if (fs.existsSync(adcPath)) {
    return { available: true, source: 'gcloud-adc' };
  }
  return { available: false, source: null };
}

function evaluateAdminClaimEligibility(userRecord) {
  if (!userRecord || typeof userRecord !== 'object') {
    return { eligible: false, reason: 'Account record missing.' };
  }

  if (userRecord.disabled === true) {
    return { eligible: false, reason: 'Account is disabled.' };
  }

  const providers = Array.isArray(userRecord.providerData) ? userRecord.providerData : [];
  if (providers.length === 0) {
    return { eligible: false, reason: 'Anonymous accounts cannot receive administrator claims.' };
  }

  if (userRecord.emailVerified !== true) {
    return { eligible: false, reason: 'Account email is not verified.' };
  }

  const claims =
    userRecord.customClaims && typeof userRecord.customClaims === 'object'
      ? { ...userRecord.customClaims }
      : {};

  if (claims.role === 'dev') {
    return {
      eligible: false,
      reason: 'Selected account is the existing developer account (role=dev). It must remain unchanged.',
    };
  }

  if (claims.role === 'admin') {
    return {
      eligible: false,
      reason: 'Selected account already holds role=admin (duplicate assignment prevented).',
    };
  }

  if (claims.role !== undefined && claims.role !== 'user') {
    return {
      eligible: false,
      reason: `Selected account has unexpected role claim ("${String(claims.role)}").`,
    };
  }

  for (const key of UNEXPECTED_PRIVILEGED_KEYS) {
    if (claims[key]) {
      return {
        eligible: false,
        reason: `Selected account carries unexpected privileged claim ("${key}").`,
      };
    }
  }

  const mergedClaims = { ...claims, role: 'admin' };
  return {
    eligible: true,
    existingClaimKeys: Object.keys(claims),
    mergedClaims,
  };
}

function loadFirebaseAdmin() {
  const fnPkgJson = path.resolve(__dirname, '..', 'functions', 'package.json');
  const req = fs.existsSync(fnPkgJson) ? createRequire(fnPkgJson) : require;
  const adminApp = req('firebase-admin/app');
  const adminAuth = req('firebase-admin/auth');
  return { ...adminApp, ...adminAuth };
}

async function computeAggregateRoleCounts(auth) {
  let totalUsers = 0;
  let adminCount = 0;
  let devCount = 0;
  let nextPageToken;

  do {
    const page = await auth.listUsers(500, nextPageToken);
    totalUsers += page.users.length;
    for (const u of page.users) {
      const role = u.customClaims && u.customClaims.role;
      if (role === 'admin') adminCount += 1;
      else if (role === 'dev') devCount += 1;
    }
    nextPageToken = page.pageToken;
  } while (nextPageToken);

  return { totalUsers, adminCount, devCount };
}

function promptLine(question) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function main() {
  const { mode } = parseCliArgs(process.argv);
  assertNoEmulatorEnv();
  assertProjectBinding();

  const credCheck = hasCompatibleAdcCredentials();
  if (!credCheck.available) {
    console.error('\n[BLOCKED] Compatible Firebase Admin SDK credentials are not available.');
    console.error('Firebase CLI login does not automatically provide Admin SDK Application Default Credentials.');
    console.error('\nTo authorize securely WITHOUT creating/downloading any service account key:');
    console.error('  1. Install Google Cloud CLI (gcloud) locally.');
    console.error('  2. Run: gcloud auth application-default login');
    console.error('  3. Run: gcloud auth application-default set-quota-project awarely-safety');
    console.error('  4. Re-run this script in --dry-run mode first.\n');
    process.exit(2);
  }

  const { initializeApp, applicationDefault, getAuth } = loadFirebaseAdmin();
  initializeApp({
    credential: applicationDefault(),
    projectId: EXPECTED_PROJECT_ID,
  });
  const auth = getAuth();

  console.log(`\nAwarely Secure Admin Claim Assignment (${mode.toUpperCase()} mode)`);
  console.log(`Target project: ${EXPECTED_PROJECT_ID}`);
  console.log(`Credential source: ${credCheck.source}`);
  console.log('Identities, emails, UIDs, and tokens will NOT be printed.\n');

  const email = await promptLine('Enter the administrator account email (interactive only): ');
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Invalid email format provided.');
  }

  let initialRecord;
  try {
    initialRecord = await auth.getUserByEmail(email);
  } catch {
    throw new Error('Account lookup failed or account does not exist in awarely-safety.');
  }

  const check = evaluateAdminClaimEligibility(initialRecord);
  if (!check.eligible) {
    console.error(`\n[REJECTED] ${check.reason}\n`);
    process.exit(1);
  }

  const beforeCounts = await computeAggregateRoleCounts(auth);
  console.log('\nPre-assignment aggregate counts:');
  console.log(`  Total accounts: ${beforeCounts.totalUsers}`);
  console.log(`  Administrator accounts: ${beforeCounts.adminCount}`);
  console.log(`  Developer accounts: ${beforeCounts.devCount}`);
  console.log(`  Target account checks: PASSED (verified, active, non-anonymous, not dev, not duplicate admin)`);
  console.log(`  Unrelated existing custom claim keys preserved: ${check.existingClaimKeys.length}`);

  if (mode !== 'apply') {
    console.log('\n[DRY-RUN] Zero changes were made. Re-run with --apply to assign { role: "admin" }.\n');
    return;
  }

  const confirmation = await promptLine(
    `\nType "YES, ASSIGN ADMIN TO ${EXPECTED_PROJECT_ID}" to confirm: `,
  );
  if (confirmation !== `YES, ASSIGN ADMIN TO ${EXPECTED_PROJECT_ID}`) {
    console.log('\n[CANCELLED] Confirmation phrase did not match. Zero changes were made.\n');
    return;
  }

  // Re-fetch and re-validate immediately before writing
  const freshRecord = await auth.getUser(initialRecord.uid);
  const recheck = evaluateAdminClaimEligibility(freshRecord);
  if (!recheck.eligible) {
    console.error(`\n[ABORTED BEFORE WRITE] ${recheck.reason}\n`);
    process.exit(1);
  }

  await auth.setCustomUserClaims(freshRecord.uid, recheck.mergedClaims);

  // Post-assignment verification via fresh Admin SDK lookup
  const verifiedRecord = await auth.getUser(freshRecord.uid);
  const assignedRole = verifiedRecord.customClaims && verifiedRecord.customClaims.role;
  const afterCounts = await computeAggregateRoleCounts(auth);

  console.log('\n[VERIFIED] Fresh Admin SDK lookup complete:');
  console.log(`  Target account role === "admin": ${assignedRole === 'admin' ? 'YES' : 'NO'}`);
  console.log(`  Total accounts: ${afterCounts.totalUsers}`);
  console.log(`  Administrator accounts: ${afterCounts.adminCount}`);
  console.log(`  Developer accounts: ${afterCounts.devCount}`);
  console.log('  Note: The administrator must sign out and sign back in to refresh their ID token.\n');
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`\n[ERROR] ${err instanceof Error ? err.message : 'Unexpected error'}\n`);
    process.exit(1);
  });
}

module.exports = {
  EXPECTED_PROJECT_ID,
  parseCliArgs,
  assertNoEmulatorEnv,
  assertProjectBinding,
  hasCompatibleAdcCredentials,
  evaluateAdminClaimEligibility,
  computeAggregateRoleCounts,
};
