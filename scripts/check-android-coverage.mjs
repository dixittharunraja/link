// Fails when the Android local tests cover less of the phone code than the floor below.
//   node scripts/check-android-coverage.mjs [path/to/report.xml]
// The report comes from `./gradlew :app:createArmDebugUnitTestCoverageReport` (src-tauri/gen/android).
// Raise the floor as tests are added; never lower it to make a change pass.
import fs from 'node:fs';
import path from 'node:path';

const FLOOR = { LINE: 9, BRANCH: 8.5 };

const report = process.argv[2]
  ?? path.join('src-tauri', 'gen', 'android', 'app', 'build', 'reports', 'coverage', 'test', 'arm', 'debug', 'report.xml');
if (!fs.existsSync(report)) {
  console.error(`android coverage: ${report} not found; run createArmDebugUnitTestCoverageReport first.`);
  process.exit(1);
}
const xml = fs.readFileSync(report, 'utf8');
// The totals are the counters after the last package.
const totals = xml.slice(xml.lastIndexOf('</package>'));
let failed = false;
for (const [type, floor] of Object.entries(FLOOR)) {
  const m = new RegExp(`<counter type="${type}" missed="(\\d+)" covered="(\\d+)"/>`).exec(totals);
  if (!m) {
    console.error(`android coverage: no ${type} counter in ${report}`);
    process.exit(1);
  }
  const covered = Number(m[2]);
  const pct = (100 * covered) / (covered + Number(m[1]));
  const ok = pct >= floor;
  failed ||= !ok;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${type.toLowerCase().padEnd(7)} ${pct.toFixed(1)}% (floor ${floor}%)`);
}
process.exit(failed ? 1 : 0);
