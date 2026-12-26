import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";

const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
const workspacePolicy = readFileSync("bunfig.toml", "utf8");

// Discover top-level jobs (two-space indentation) and slice each job's section.
const jobNames = [...workflow.matchAll(/^  ([a-z][\w-]*):\s*$/gm)].map((match) => match[1]);
assert.ok(jobNames.length >= 2, "Workflow must declare its jobs");
const section = (name: string) => {
  const start = workflow.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `Missing workflow job: ${name}`);
  const next = jobNames
    .map((other) => ({ name: other, index: workflow.indexOf(`  ${other}:`, start + 1) }))
    .filter((entry) => entry.index > start)
    .sort((left, right) => left.index - right.index)[0];
  return workflow.slice(start, next ? next.index : workflow.length);
};

const expectedJobs = ["static", "unit", "ui", "integration", "e2e", "node-fallback", "image"];
for (const job of expectedJobs) assert.ok(jobNames.includes(job), `Missing verification job: ${job}`);
assert.ok(jobNames.includes("publish-web-assets"), "Missing publish-web-assets job");
const verifyJobs = jobNames.filter((name) => name !== "publish-web-assets");
assert.deepEqual(verifyJobs, expectedJobs, "Verification jobs must be exactly the read-only set");

for (const name of verifyJobs) {
  const job = section(name);
  assert.match(
    job,
    /^    permissions:\r?\n      contents: read\s*$/m,
    `${name} must be read-only`,
  );
  assert.match(
    job,
    /bun install --frozen-lockfile --ignore-scripts --no-cache/,
    `${name} must reject lockfile drift`,
  );
  const setupLocal = job.indexOf("bun --bun run setup:local");
  const buildServer = job.indexOf(name === "image" ? "bun --bun run verify:task -- T035 --ci-background" : "bun --bun run build:server");
  if (name === "ui") {
    assert.ok(setupLocal !== -1 && setupLocal < job.indexOf("bun scripts/ui-affected.ts"));
    assert.doesNotMatch(job, /build:server|db:generate|prisma generate/);
  } else assert.ok(
    setupLocal !== -1 && buildServer !== -1 && setupLocal < buildServer,
    `${name} must create the ignored local env before Prisma generation`,
  );
  assert.match(
    job,
    /uses: oven-sh\/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6[\s\S]*?bun-version: 1\.5\.0/,
    `${name} must set up exact runtimes without installing or restoring a dependency cache`,
  );
  assert.doesNotMatch(
    job,
    /GH_TOKEN|secrets\./,
    `Untrusted verification code in ${name} must not receive credentials`,
  );
}

assert.doesNotMatch(
  workflow,
  /uses:\s*actions\/cache|package-manager-cache:\s*true|cache:\s*true/,
  "Verification must never restore a dependency cache",
);

// The integration matrix shards must reference files that actually exist, so the shard
// lists cannot silently rot when suites are added or renamed.
const nodeJobs = ["e2e", "node-fallback"];
for (const name of nodeJobs) assert.match(section(name), /uses: actions\/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce[\s\S]*?node-version-file: \.node-version[\s\S]*?package-manager-cache: false/, `${name} must use the pinned Node fallback`);
for (const name of verifyJobs.filter(name => !nodeJobs.includes(name))) assert.doesNotMatch(section(name), /actions\/setup-node/, "Node is reserved for the Playwright runner and the Node fallback check");
assert.match(section("node-fallback"), /run: bun --bun run db:seed[\s\S]*?run: bun scripts\/node-smoke\.ts/, "The Node fallback job must smoke the compiled API and worker");
const integration = section("integration");
const shardFiles = [...integration.matchAll(/^            (\S+\.ts)$/gm)].map((match) => match[1]);
assert.ok(shardFiles.length >= 30, "Integration must shard the full suite list");
assert.match(
  integration,
  /mapfile -t tests < <\(printf '%s\\n' "\$INTEGRATION_TESTS" \| awk 'NF'\)[\s\S]*?bun scripts\/run-bun-tests\.ts --integration "\$\{tests\[@\]\}"/,
  "Integration shard paths must be passed as arguments rather than shell commands",
);
assert.match(
  integration,
  /contains\(matrix\.shard\.files, 'pdf-renderer\.integration\.ts'\)[\s\S]*?bun --bun scripts\/install-ci-chromium\.ts/,
  "The PDF integration shard must install its pinned Chromium runtime",
);
const firstShardStart = integration.indexOf("        - files: |");
const secondShardStart = integration.indexOf("        - files: |", firstShardStart + 1);
const browserShard = integration.slice(firstShardStart, secondShardStart);
for (const file of ["apps/api/tests/period-intake-ui.integration.ts", "packages/server/tests/pdf-renderer.integration.ts", "tests/document-version.integration.ts", "tests/document-templates.integration.ts"]) {
  assert.ok(browserShard.includes(file), `${file} must stay in the browser-enabled integration shard`);
}
assert.match(
  integration,
  /Allow Chromium sandbox user namespaces on Ubuntu 24[\s\S]*?contains\(matrix\.shard\.files, 'pdf-renderer\.integration\.ts'\)[\s\S]*?kernel\.apparmor_restrict_unprivileged_userns=0/,
  "The PDF integration shard must allow its sandbox on Ubuntu 24",
);
const declared = new Set(shardFiles);
assert.equal(declared.size, shardFiles.length, "Each integration suite must be assigned to exactly one CI shard");
const packageScripts: Record<string, string> = JSON.parse(readFileSync("package.json", "utf8")).scripts;
assert.match(section("static"), /run: bun --bun run build:server[\s\S]*?run: bun --bun run typecheck:built/);
assert.equal(packageScripts.typecheck, "bun --bun run build:server && bun --bun run typecheck:built");
assert.match(packageScripts["typecheck:built"], /tsc -p tsconfig.tests.json --noEmit && tsc -p tsconfig.tools.json --noEmit && bun --bun run --parallel "ng build web" "ng build ui"/);
assert.match(section("unit"), /run: bun --bun run test:unit[\s\S]*?run: bun scripts\/generate-tb-fixtures\.ts --check/);
assert.match(section("ui"), /fail-fast: false[\s\S]*?shard: \[1, 2, 3\][\s\S]*?run: bun scripts\/ui-affected\.ts \$\{\{ matrix\.shard \}\}/);
const integrationCommand = "bun scripts/run-bun-tests.ts --integration ";
assert.ok(packageScripts["test:integration"].startsWith(integrationCommand));
const suiteFiles = packageScripts["test:integration"].slice(integrationCommand.length).trim().split(/\s+/);
assert.ok(suiteFiles.every(file => file.endsWith(".ts")));
assert.ok(packageScripts.lint.startsWith("bun scripts/verify-tooling.ts && "));
assert.equal(new Set(suiteFiles).size, suiteFiles.length, "Duplicate suite in test:integration");
// Comparing two explicit lists alone misses suites absent from both.
for (const root of ["tests", "apps/api/tests", "packages/server/tests"]) {
  for (const path of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!path.endsWith(".integration.ts")) continue;
    const file = root + "/" + path.replaceAll("\\", "/");
    assert.ok(declared.has(file), `Integration suite ${file} is missing from CI`);
  }
}
for (const file of declared) {
  assert.ok(suiteFiles.includes(file), `CI shard suite ${file} is missing from test:integration`);
}
for (const file of suiteFiles) {
  assert.ok(declared.has(file), `Integration suite ${file} is missing from the CI shards`);
  assert.ok(existsSync(file), `Shard references missing test file: ${file}`);
}

const e2e = section("e2e");
assert.match(
  e2e,
  /bun --bun scripts\/install-ci-chromium\.ts/,
  "The e2e job must install the pinned Chromium runtime",
);
assert.match(
  e2e,
  /Allow Chromium sandbox user namespaces on Ubuntu 24/,
  "The e2e job must keep the Ubuntu 24 sandbox allowance",
);
assert.match(
  e2e,
  /RUN_LIVE_E2E: "1"/,
  "The e2e job must enable the live end-to-end suite",
);
assert.match(
  e2e,
  /if: always\(\)[\s\S]*?name: e2e-diagnostics-\$\{\{ github\.sha \}\}/,
  "The e2e job must always upload its diagnostics",
);

const image = section("image");
// Two server compiles at once exceed the memory of the hosted runner, so T035 starts the image build after its own compile.
assert.match(image, /run: bun --bun run verify:task -- T035 --ci-background\r?\n/);
assert.doesNotMatch(image, /build:linux/);
assert.doesNotMatch(image, /run: bun --bun run build:server/);
const recipe = readFileSync("scripts/verify-task.ts", "utf8");
assert.match(recipe, /T035: \['build:server', 'pdf-renderer', 'document-version', 'pdf-seccomp', 'build:linux', 'pdf-render-runtime'\]/);
assert.match(recipe, /background && step === 'pdf-renderer'\) \{[\s\S]*?'start', 'image', 'bun', '--bun', 'run', 'build:linux'\][\s\S]*?process\.exit\(started\.status \|\| 1\);\s+waitForBuild\('browser', 600\);/);
assert.match(recipe, /step === 'build:linux'\) \{\s+waitForBuild\('image', 900\);/);
assert.match(
  image,
  /bun --bun scripts\/install-ci-chromium\.ts[\s\S]*?bun --bun run verify:task -- T035/,
  "The image job must install the PDF renderer browser before the T035 gate",
);
assert.match(
  image,
  /bun --bun run infra:up[\s\S]*?bun --bun run db:migrate[\s\S]*?bun --bun run db:roles[\s\S]*?bun --bun run db:seed[\s\S]*?bun --bun run smoke:linux/,
  "The Linux runtime smoke must run against migrated, seeded local services",
);
assert.match(
  image,
  /verify:task -- T035[\s\S]*?smoke:linux[\s\S]*?name: Package verified build[\s\S]*?docker create auditsphere-local:compatibility[\s\S]*?for name in web ui; do[\s\S]*?docker cp "\$container:\/app\/dist\/\$name\/browser\/\."[\s\S]*?test -s "dist\/\$name\/browser\/index.html"[\s\S]*?tar -czf release\/web.tar.gz -C dist web\/browser ui\/browser/,
  "Package only the Angular output extracted from the verified image",
);
assert.match(
  image,
  /Allow Chromium sandbox user namespaces on Ubuntu 24[\s\S]*?kernel\.apparmor_restrict_unprivileged_userns=0[\s\S]*?bun --bun run verify:task -- T035/,
  "The image job must enable sandboxed Chromium on Ubuntu 24 before the T035 gate",
);
assert.match(
  image,
  /bun --bun run verify:task -- T035/,
  "The image job must run the PDF runtime gate",
);
assert.match(
  image,
  /uses: actions\/upload-artifact@v6[\s\S]*?name: verified-build-\$\{\{ github\.sha \}\}/,
  "The image job must upload the verified build artifact",
);

// Background setup (scripts/ci-background.sh) must always be awaited in the same job,
// before the first step that depends on it, so a failed pull or download fails the job.
for (const name of verifyJobs) {
  const job = section(name);
  for (const match of job.matchAll(/ci-background\.sh start ([a-z][a-z0-9-]*)/g)) {
    if (name === "image" && (match[1] === "image" || match[1] === "browser")) {
      assert.ok(job.indexOf("verify:task -- T035 --ci-background", match.index) > match.index);
      continue;
    }
    const waitAt = job.indexOf(`ci-background.sh wait ${match[1]}`, match.index);
    assert.ok(waitAt !== -1, `${name} starts ${match[1]} in the background but never waits for it`);
    if (match[1] === "infra") {
      for (const step of ["bun --bun run db:migrate", "bun --bun run smoke:linux", "Run integration shard", "Start compiled local services", "bun scripts/node-smoke.ts"]) {
        const at = job.indexOf(step, match.index);
        assert.ok(at === -1 || waitAt < at, `${name} must wait for local infrastructure before "${step}"`);
      }
    }
    if (match[1] === "image") {
      const t035 = job.indexOf("verify:task -- T035", match.index);
      assert.ok(t035 === -1 || waitAt < t035, `${name} must finish the background image build before T035`);
    }
    if (match[1] === "browser") {
      const firstBrowserUse = ["verify:task -- T035", "Run integration shard", "test:e2e"].map((step) => job.indexOf(step, match.index)).filter((index) => index !== -1);
      assert.ok(firstBrowserUse.every((index) => waitAt < index), `${name} must wait for Chromium before browser-dependent tests`);
    }
  }
}
assert.match(section("image"), /name: Package verified build\r?\n        if: github\.event_name != 'pull_request'/, "Packaging only runs where publication can consume it");

const publish = section("publish-web-assets");
assert.match(
  publish,
  /^    needs: \[static, unit, ui, integration, e2e, node-fallback, image\]\s*$/m,
  "Publication must wait for every verification job",
);
assert.match(
  publish,
  /^    permissions:\r?\n      contents: write\s*$/m,
  "Only the asset publisher may write repository contents",
);
assert.match(
  publish,
  /if: github\.event_name != 'pull_request' && github\.ref == 'refs\/heads\/main'/,
  "Asset publication must be limited to main pushes",
);
assert.match(
  publish,
  /uses: actions\/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131(?:[ \t]+#[^\r\n]*)?\r?\n[ \t]+with:\r?\n[ \t]+name: verified-build-\$\{\{ github\.sha \}\}/,
  "Publisher must use the pinned Node.js 24 downloader and consume this verified commit’s artifact",
);
assert.match(
  publish,
  /GH_TOKEN:\s*\$\{\{ github\.token \}\}/,
  "Publisher token must be scoped to the publication job",
);
assert.match(section("static"), /run: bash scripts\/test-web-publisher\.sh/, "Run the offline publisher scenarios");
assert.doesNotMatch(publish, /--clobber|gh release (delete|edit)|actions\/checkout/, "Never rewrite a release or check out code in the writer");
assert.match(publish, /sha256sum --check SHA256SUMS[\s\S]*releases\?per_page=100[\s\S]*git\/matching-refs\/tags[\s\S]*gh release create/, "Reconcile before creating a release");
assert.match(
  workflow,
  /^permissions:\r?\n  contents: read\s*$/m,
  "Workflow default permissions must be read-only",
);

assert.match(workspacePolicy, /^linker = "isolated"$/m, "Use isolated dependency resolution");
assert.match(workspacePolicy, /^minimumReleaseAge = 86400$/m, "Keep the dependency age floor");
assert.match(section("static"), /bun scripts\/verify-bun-install-policy\.ts/, "Run resolved peer, engine and denied-script checks");
assert.match(section("static"), /bun audit --audit-level=moderate/, "Retain the mandatory moderate-level security audit");
// The image installs dependencies from manifests copied before the source tree. A workspace
// whose package.json is missing there builds locally but fails late in the image job.
const dockerfile = readFileSync("Dockerfile", "utf8");
// The image builds offline after dependency installation. Its committed query module has to
// survive the general exclusion of generated output, even on a clean checkout.
const contextRules = readFileSync(".dockerignore", "utf8").split(/\r?\n/).map(line => line.trim());
const generatedExclusion = contextRules.lastIndexOf("**/generated");
if (generatedExclusion >= 0) {
  for (const rule of ["!packages/server/src/typed-sql/generated", "!packages/server/src/typed-sql/generated/**"]) {
    assert.ok(contextRules.lastIndexOf(rule) > generatedExclusion, `Docker context must restore ${rule.slice(1)}`);
  }
}
assert.ok(existsSync("packages/server/src/typed-sql/generated/sql.ts"), "TypedSQL snapshot missing from checkout");
assert.match(dockerfile, /bun --bun run build\s+[\s\S]*COPY --from=build \/app\/dist .\/dist/);
assert.match(dockerfile, /FROM manifests AS compatibility[\s\S]*bun install --frozen-lockfile --ignore-scripts --production/);
const imageInstall = dockerfile.indexOf("bun install --frozen-lockfile");
assert.notEqual(imageInstall, -1, "Dockerfile must install with a frozen lockfile");
for (const root of ["apps", "packages"]) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const manifest = `${root}/${entry.name}/package.json`;
    if (!entry.isDirectory() || !existsSync(manifest)) continue;
    const copied = dockerfile.indexOf(`COPY ${manifest} ${manifest}`);
    assert.ok(
      copied !== -1 && copied < imageInstall,
      `Dockerfile must copy ${manifest} before bun install`,
    );
  }
}
console.log("CI workflow security, sharding and clean-install invariants passed.");
