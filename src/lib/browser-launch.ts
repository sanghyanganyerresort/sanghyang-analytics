/**
 * Opsi peluncuran Chrome Puppeteer di luar Vercel (komputer staf, mesin pengembang, dan runner CI).
 *
 * Distro Linux yang membatasi user namespace lewat AppArmor (misalnya Ubuntu 24.04 pada GitHub Actions) membuat
 * sandbox Chrome gagal dengan "No usable sandbox!". Sandbox dinonaktifkan otomatis di lingkungan CI/GitHub Actions
 * atau bila PUPPETEER_NO_SANDBOX=1 disetel eksplisit; komputer staf lokal tetap memakai sandbox bawaan.
 */
export function localLaunchOptions(env: Record<string, string | undefined> = process.env) {
  const noSandbox =
    env.PUPPETEER_NO_SANDBOX === "1" ||
    env.GITHUB_ACTIONS === "true" ||
    env.CI === "true";
  return {
    headless: true as const,
    args: noSandbox ? ["--no-sandbox", "--disable-setuid-sandbox"] : [],
    executablePath: env.PUPPETEER_EXECUTABLE_PATH?.trim() || undefined,
  };
}
