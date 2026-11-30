/**
 * Status jalur resmi media sosial tanpa login ke akun Sanghyang, per sumber, untuk job sosmed dan tampilan Langkah 1.
 * Hanya nama kunci yang disebut; nilai kunci tidak pernah keluar dari server.
 *
 * Batas yang diperiksa 16 Nov 2026: robots.txt instagram.com dan facebook.com melarang semua perayap; komentar
 * Instagram hanya bisa dibaca dari akun pemilik postingan (izin instagram_manage_comments); Business Discovery memberi
 * keterangan, waktu, dan jumlah suka/komentar postingan akun bisnis lain, bukan isi komentarnya; oEmbed TikTok hanya
 * mengembalikan pemutar video.
 */
import { BUSINESS_DISCOVERY_DOCS } from "./adapters/instagram-graph";
import { TIKTOK_OEMBED_DOCS } from "./adapters/tiktok-oembed";
import { SOCIAL_POST_CATEGORY } from "./outlet-filters";
import { OWN_SOCIAL_POST_CATEGORY } from "./promo-radar";

export type SocialSourceId = "instagram-business-discovery" | "tiktok-oembed";
export type SocialSourceState = "siap" | "belum-dikonfigurasi" | "menunggu-keputusan" | "tanpa-target";

export interface SocialSourceStatus {
  id: SocialSourceId;
  label: string;
  state: SocialSourceState;
  /** Untuk pemilik: diawali keadaan sumber ("Siap", "Belum dikonfigurasi", "Belum ada target"), lalu tindakan yang dibutuhkan. */
  detail: string;
  missingEnvKeys: string[];
  /** Data yang bisa didapat dari jalur ini, supaya harapan pemilik sesuai. */
  yields: string;
  documentationUrl: string;
}

export interface ExtensionSocialSyncSummary {
  instagramPosts: number;
  tiktokPosts: number;
  totalPosts: number;
  trackedAccounts: number;
  latestSyncedAt: string | null;
  latestRunStatus: "running" | "success" | "partial" | "failed" | null;
  activeSyncRunning: boolean;
}

export interface SocialTargets {
  /** URL video TikTok yang sudah tercatat di radar promo. */
  tiktokVideos: number;
  /** Ringkasan data sinkronisasi Ekstensi Chrome di DB lokal (opsional bagi pemanggil unit tanpa DB). */
  extensionSync?: ExtensionSocialSyncSummary | null;
}

const INSTAGRAM_KEYS = ["INSTAGRAM_GRAPH_ACCESS_TOKEN", "INSTAGRAM_BUSINESS_ACCOUNT_ID"];
const ACTIVE_SYNC_RECENCY_MS = 15 * 60_000;

const missing = (env: Record<string, string | undefined>, keys: string[]) => keys.filter((k) => !env[k]?.trim());
const fillText = (keys: string[]) => `Belum dikonfigurasi: isi ${keys.join(" dan ")}`;

export function formatExtensionSyncDetail(ext: ExtensionSocialSyncSummary): string {
  const igFmt = ext.instagramPosts.toLocaleString("id-ID");
  const ttFmt = ext.tiktokPosts.toLocaleString("id-ID");
  const accFmt = ext.trackedAccounts.toLocaleString("id-ID");
  const runningNote = ext.activeSyncRunning ? " (sinkronisasi aktif sedang berjalan)" : "";
  return `Disinkronkan lewat Ekstensi Chrome: ${igFmt} postingan Instagram & ${ttFmt} postingan TikTok dari ${accFmt} akun terpantau di basis data${runningNote}.`;
}

export function socialSourceStatuses(env: Record<string, string | undefined>, targets: SocialTargets): SocialSourceStatus[] {
  const sessionMode = env.SOCIAL_RESEARCH_SESSION?.trim();
  const hasGraphKeys = INSTAGRAM_KEYS.every((k) => Boolean(env[k]?.trim()));
  const igMissing = missing(env, INSTAGRAM_KEYS);
  const extSync = targets.extensionSync ?? null;
  const hasExtensionData = Boolean(extSync && extSync.totalPosts > 0);
  const hasExplicitEmptyExtension = extSync !== null && extSync.totalPosts === 0;
  const isResearchSessionNote = !hasGraphKeys && (sessionMode === "needs_login" || sessionMode === "active");

  const instagramStatus: SocialSourceStatus = hasGraphKeys
    ? {
        id: "instagram-business-discovery",
        label: "Instagram (Business Discovery)",
        state: "siap",
        detail: "Siap: postingan publik akun bisnis kompetitor dibaca tiap malam.",
        missingEnvKeys: [],
        yields: "Postingan publik akun bisnis kompetitor: keterangan, waktu, jumlah suka dan komentar. Isi komentar tidak tersedia.",
        documentationUrl: BUSINESS_DISCOVERY_DOCS,
      }
    : hasExtensionData && extSync
      ? {
          id: "instagram-business-discovery",
          label: "Instagram & TikTok (Ekstensi Chrome)",
          state: "siap",
          detail: formatExtensionSyncDetail(extSync),
          missingEnvKeys: [],
          yields: "Postingan publik, metrik tayang/suka/komentar, dan komentar tamu anonim yang disinkronkan lewat Ekstensi Chrome Sanghyang Market Sync.",
          documentationUrl: BUSINESS_DISCOVERY_DOCS,
        }
      : isResearchSessionNote || hasExplicitEmptyExtension
        ? {
            id: "instagram-business-discovery",
            label: "Instagram (Ekstensi Chrome)",
            state: "belum-dikonfigurasi",
            detail:
              "Sinkronisasi postingan dan komentar media sosial dikelola langsung dari peramban staf melalui Ekstensi Chrome Sanghyang Market Sync.",
            missingEnvKeys: [],
            yields: "Isi komentar tamu dan postingan publik dibaca lewat Ekstensi Chrome Sanghyang Market Sync dari peramban staf.",
            documentationUrl: BUSINESS_DISCOVERY_DOCS,
          }
        : {
            id: "instagram-business-discovery",
            label: "Instagram (Business Discovery)",
            state: "belum-dikonfigurasi",
            detail: `${fillText(igMissing)}. Token boleh dari akun Instagram profesional mana pun yang tersambung ke halaman Facebook.`,
            missingEnvKeys: igMissing,
            yields: "Postingan publik akun bisnis kompetitor: keterangan, waktu, jumlah suka dan komentar. Isi komentar tidak tersedia.",
            documentationUrl: BUSINESS_DISCOVERY_DOCS,
          };

  return [
    instagramStatus,
    {
      id: "tiktok-oembed",
      label: "TikTok oEmbed",
      state: targets.tiktokVideos ? "siap" : "tanpa-target",
      detail: targets.tiktokVideos
        ? `Siap tanpa kunci: ${targets.tiktokVideos} video yang tercatat diperiksa masih tersedia atau tidak.${sessionMode === "needs_login" ? " Pembaruan postingan dan komentar TikTok dikelola lewat Ekstensi Chrome Sanghyang Market Sync." : ""}`
        : "Belum ada target: tanpa kunci, tetapi belum ada URL video TikTok yang tercatat untuk diperiksa.",
      missingEnvKeys: [],
      yields: "Pemeriksaan video yang sudah tercatat masih tersedia. Keterangan, jumlah tonton, dan komentar tidak tersedia lewat oEmbed.",
      documentationUrl: TIKTOK_OEMBED_DOCS,
    },
  ];
}

export function accountKeyFromPost(row: {
  source: string;
  competitorId: string;
  sourceUrl: string | null;
  description: string | null;
}): string {
  if (row.description?.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(row.description) as { account?: unknown };
      if (typeof parsed.account === "string" && parsed.account.trim()) {
        return `${row.source}:${parsed.account.trim().replace(/^@/, "").toLowerCase()}`;
      }
    } catch {
      // Abaikan deskripsi non-JSON; lanjut ekstrak handle dari URL sumber.
    }
  }
  if (row.sourceUrl) {
    const igMatch = row.sourceUrl.match(/instagram\.com\/([A-Za-z0-9._]{1,30})\/(?:p|reels?)\//i);
    if (igMatch) return `Instagram:${igMatch[1].toLowerCase()}`;
    const ttMatch = row.sourceUrl.match(/tiktok\.com\/@([A-Za-z0-9._-]+)\/(?:video|photo)\//i);
    if (ttMatch) return `TikTok:${ttMatch[1].toLowerCase()}`;
  }
  return `${row.source}:${row.competitorId}`;
}

interface SocialTargetsAggregateRow {
  instagram_posts: number;
  tiktok_posts: number;
  tracked_accounts: number;
  latest_captured_at: Date | null;
}

/** Hitungan target dan ringkasan sinkronisasi Ekstensi Chrome dari DB lokal untuk socialSourceStatuses & scrapeSocialBuzz. */
export async function countSocialTargets(): Promise<SocialTargets> {
  const { db } = await import("../db");
  const [tiktokVideos, latestSocialRun, aggregate] = await Promise.all([
    db.competitorPromotion.count({
      where: { sourceUrl: { contains: "tiktok.com/@" }, AND: { sourceUrl: { contains: "/video/" } } },
    }),
    db.scrapeRun.findFirst({
      where: { job: "social", recordsSaved: { gt: 0 } },
      orderBy: { startedAt: "desc" },
      select: { status: true, startedAt: true, finishedAt: true },
    }),
    typeof db.$queryRaw === "function"
      ? db.$queryRaw<SocialTargetsAggregateRow[]>`
          SELECT
            COUNT(*) FILTER (WHERE source = 'Instagram')::int AS instagram_posts,
            COUNT(*) FILTER (WHERE source = 'TikTok')::int AS tiktok_posts,
            COUNT(DISTINCT account_key)::int AS tracked_accounts,
            MAX("capturedAt") AS latest_captured_at
          FROM (
            SELECT
              source,
              "capturedAt",
              COALESCE(
                CASE
                  WHEN description IS NOT NULL
                    AND left(btrim(description, E' \\t\\r\\n'), 1) = '{'
                    AND pg_input_is_valid(description, 'jsonb')
                  THEN (
                    CASE
                      WHEN jsonb_typeof((description::jsonb)->'account') = 'string'
                        AND btrim((description::jsonb)->>'account', E' \\t\\r\\n') <> ''
                      THEN source || ':' || lower(regexp_replace(btrim((description::jsonb)->>'account', E' \\t\\r\\n'), '^@', ''))
                      ELSE NULL
                    END
                  )
                  ELSE NULL
                END,
                CASE
                  WHEN "sourceUrl" IS NOT NULL AND "sourceUrl" ~* 'instagram\\.com/([A-Za-z0-9._]{1,30})/(?:p|reels?)/'
                  THEN 'Instagram:' || lower((regexp_match("sourceUrl", 'instagram\\.com/([A-Za-z0-9._]{1,30})/(?:p|reels?)/', 'i'))[1])
                  WHEN "sourceUrl" IS NOT NULL AND "sourceUrl" ~* 'tiktok\\.com/@([A-Za-z0-9._-]+)/(?:video|photo)/'
                  THEN 'TikTok:' || lower((regexp_match("sourceUrl", 'tiktok\\.com/@([A-Za-z0-9._-]+)/(?:video|photo)/', 'i'))[1])
                  ELSE source || ':' || "competitorId"::text
                END
              ) AS account_key
            FROM "CompetitorPromotion"
            WHERE category IN (${OWN_SOCIAL_POST_CATEGORY}, ${SOCIAL_POST_CATEGORY})
              AND source IN ('Instagram', 'TikTok')
          ) AS sub
        `
      : (async (): Promise<SocialTargetsAggregateRow[]> => {
          // Kompatibilitas mock unit test parsial tanpa `$queryRaw`.
          const syncedPosts = await db.competitorPromotion.findMany({
            where: {
              category: { in: [OWN_SOCIAL_POST_CATEGORY, SOCIAL_POST_CATEGORY] },
              source: { in: ["Instagram", "TikTok"] },
            },
            select: { source: true, competitorId: true, sourceUrl: true, capturedAt: true, description: true },
          });
          let instagramPosts = 0;
          let tiktokPosts = 0;
          let latestCapturedMs = 0;
          const accounts = new Set<string>();
          for (const row of syncedPosts) {
            if (row.source === "Instagram") instagramPosts++;
            else if (row.source === "TikTok") tiktokPosts++;
            accounts.add(accountKeyFromPost(row));
            const ts = row.capturedAt.getTime();
            if (Number.isFinite(ts) && ts > latestCapturedMs) latestCapturedMs = ts;
          }
          return [
            {
              instagram_posts: instagramPosts,
              tiktok_posts: tiktokPosts,
              tracked_accounts: accounts.size,
              latest_captured_at: latestCapturedMs > 0 ? new Date(latestCapturedMs) : null,
            },
          ];
        })(),
  ]);

  const agg = aggregate[0];
  const instagramPosts = Number(agg?.instagram_posts ?? 0);
  const tiktokPosts = Number(agg?.tiktok_posts ?? 0);
  const trackedAccounts = Number(agg?.tracked_accounts ?? 0);
  const latestCapturedMs =
    agg?.latest_captured_at instanceof Date && Number.isFinite(agg.latest_captured_at.getTime())
      ? agg.latest_captured_at.getTime()
      : 0;

  const runTimeMs = latestSocialRun
    ? (latestSocialRun.finishedAt ?? latestSocialRun.startedAt).getTime()
    : 0;
  const newestMs = Math.max(latestCapturedMs, runTimeMs);
  const activeSyncRunning =
    latestSocialRun?.status === "running" &&
    newestMs > 0 &&
    Date.now() - newestMs <= ACTIVE_SYNC_RECENCY_MS;

  return {
    tiktokVideos,
    extensionSync: {
      instagramPosts,
      tiktokPosts,
      totalPosts: instagramPosts + tiktokPosts,
      trackedAccounts,
      latestSyncedAt: newestMs > 0 ? new Date(newestMs).toISOString() : null,
      latestRunStatus: latestSocialRun?.status ?? null,
      activeSyncRunning,
    },
  };
}
