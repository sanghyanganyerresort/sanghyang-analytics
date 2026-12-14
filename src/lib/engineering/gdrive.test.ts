import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  _resetGoogleDriveTokenCache,
  buildGdrivePhotoPath,
  downloadBappPhotoFromGoogleDrive,
  formatBappJobFolderName,
  formatBappMonthFolderName,
  isGoogleDriveBappConfigured,
  parseGdrivePhotoPath,
  uploadBappPhotosToGoogleDrive,
} from "./gdrive";

const PROP = "2e439433-e59f-4e56-93eb-32f6ee129bf1";
const JOB = "55555555-5555-4555-8555-555555555551";
const OTHER_JOB = "66666666-6666-4666-8666-666666666661";

const VALID_ENV = {
  GOOGLE_OAUTH_CLIENT_JSON: JSON.stringify({ client_id: "cid-1", client_secret: "csec-1" }),
  GOOGLE_DRIVE_REFRESH_TOKEN: "rt-drive-1",
  GOOGLE_DRIVE_BAPP_ROOT_FOLDER_ID: "1RootFolderId123456",
};

describe("gdrive: penamaan folder Pilihan A, validasi jalur, unggah, rollback, dan unduh privat", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    _resetGoogleDriveTokenCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    _resetGoogleDriveTokenCache();
  });

  it("memformat nama folder bulan dan folder BAPP dengan bersih serta aman terhadap karakter terlarang", () => {
    expect(formatBappMonthFolderName("2026-12-14")).toEqual({
      monthKey: "2026-12",
      folderName: "2026-12 (Desember 2026)",
    });
    expect(formatBappMonthFolderName("2027-01-05")).toEqual({
      monthKey: "2027-01",
      folderName: "2027-01 (Januari 2027)",
    });
    expect(() => formatBappMonthFolderName("14-12-2026")).toThrow();
    expect(() => formatBappMonthFolderName("2026-13-01")).toThrow();

    expect(formatBappJobFolderName("2026-12-14", "WO/2026/12/0007", "Perbaikan AC: Kamar 207 / Bocor")).toBe(
      "BAPP 14-12-2026 - WO-2026-12-0007 - Perbaikan AC- Kamar 207 - Bocor",
    );
    expect(formatBappJobFolderName("2026-12-14", "", "Cat ulang lobby")).toBe("BAPP 14-12-2026 - Cat ulang lobby");
  });

  it("memvalidasi format jalur gdrive secara ketat (anti-IDOR lintas properti/pekerjaan)", () => {
    const stored = buildGdrivePhotoPath(PROP, JOB, "1DriveFileIdABCDEF123");
    expect(stored).toBe(`gdrive:${PROP}/${JOB}/1DriveFileIdABCDEF123`);
    expect(parseGdrivePhotoPath(stored, PROP, JOB)).toBe("1DriveFileIdABCDEF123");
    expect(parseGdrivePhotoPath(stored, PROP, OTHER_JOB)).toBeNull();
    expect(parseGdrivePhotoPath(stored, OTHER_JOB, JOB)).toBeNull();
    expect(parseGdrivePhotoPath(`${PROP}/${JOB}/bapp-sebelum-11111111-1111-4111-8111-111111111111.jpg`, PROP, JOB)).toBeNull();
    expect(parseGdrivePhotoPath(`gdrive:${PROP}/${JOB}/../evil`, PROP, JOB)).toBeNull();
    expect(parseGdrivePhotoPath(`gdrive:${PROP}/${JOB}/short`, PROP, JOB)).toBeNull();
  });

  it("mendeteksi konfigurasi Google Drive hanya bila token, folder utama, dan klien OAuth lengkap", () => {
    expect(isGoogleDriveBappConfigured(VALID_ENV)).toBe(true);
    expect(isGoogleDriveBappConfigured({ ...VALID_ENV, GOOGLE_DRIVE_REFRESH_TOKEN: "" })).toBe(false);
    expect(isGoogleDriveBappConfigured({ ...VALID_ENV, GOOGLE_DRIVE_BAPP_ROOT_FOLDER_ID: "" })).toBe(false);
    expect(isGoogleDriveBappConfigured({ ...VALID_ENV, GOOGLE_DRIVE_BAPP_ROOT_FOLDER_ID: "bad" })).toBe(false);
    expect(isGoogleDriveBappConfigured({ ...VALID_ENV, GOOGLE_OAUTH_CLIENT_JSON: "" })).toBe(false);
  });

  it("membuat folder bulan + folder BAPP lalu mengunggah foto sebelum & sesudah, serta memakai ulang folder bulan & token pada unggahan kedua", async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    let monthExists = false;
    let fileSeq = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const bodyStr =
        typeof init?.body === "string"
          ? init.body
          : init?.body instanceof URLSearchParams
            ? init.body.toString()
            : init?.body instanceof Uint8Array
              ? Buffer.from(init.body).toString("utf8")
              : undefined;
      calls.push({ url, method, body: bodyStr });

      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "tok-123", expires_in: 3600 }), { status: 200 });
      }
      if (url.startsWith("https://www.googleapis.com/drive/v3/files?") && method === "GET") {
        return new Response(
          JSON.stringify({ files: monthExists ? [{ id: "1MonthFolderDes2026", name: "2026-12 (Desember 2026)" }] : [] }),
          { status: 200 },
        );
      }
      if (url.startsWith("https://www.googleapis.com/drive/v3/files?") && method === "POST") {
        const meta = JSON.parse(bodyStr ?? "{}") as { name: string; appProperties?: Record<string, string> };
        if (meta.appProperties?.role === "bapp-month") {
          monthExists = true;
          return new Response(JSON.stringify({ id: "1MonthFolderDes2026" }), { status: 200 });
        }
        return new Response(JSON.stringify({ id: `1BappFolder_${++fileSeq}12345` }), { status: 200 });
      }
      if (url.startsWith("https://www.googleapis.com/upload/drive/v3/files?")) {
        return new Response(JSON.stringify({ id: `1PhotoFile_${++fileSeq}ABCDEF` }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const first = await uploadBappPhotosToGoogleDrive(
      {
        propertyId: PROP,
        jobId: JOB,
        jobNumber: "WO/2026/12/0007",
        jobTitle: "AC Kamar 207 Bocor",
        completedDate: "2026-12-14",
        photos: [
          { slot: "before", ext: "jpg", contentType: "image/jpeg", bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) },
          { slot: "after", ext: "png", contentType: "image/png", bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
        ],
      },
      VALID_ENV,
    );

    expect(first.monthFolderId).toBe("1MonthFolderDes2026");
    expect(first.uploadedFileIds).toHaveLength(2);
    expect(first.paths.before).toBe(`gdrive:${PROP}/${JOB}/${first.uploadedFileIds[0]}`);
    expect(first.paths.after).toBe(`gdrive:${PROP}/${JOB}/${first.uploadedFileIds[1]}`);

    const postBodies = calls.filter((c) => c.method === "POST").map((c) => c.body ?? "");
    expect(postBodies.some((b) => b.includes("2026-12 (Desember 2026)"))).toBe(true);
    expect(postBodies.some((b) => b.includes("BAPP 14-12-2026 - WO-2026-12-0007 - AC Kamar 207 Bocor"))).toBe(true);
    expect(postBodies.some((b) => b.includes('"name":"sebelum.jpg"'))).toBe(true);
    expect(postBodies.some((b) => b.includes('"name":"sesudah.png"'))).toBe(true);

    // Unggahan kedua di bulan sama: tidak minta token ulang dan tidak membuat folder bulan ganda
    calls.length = 0;
    const second = await uploadBappPhotosToGoogleDrive(
      {
        propertyId: PROP,
        jobId: OTHER_JOB,
        jobNumber: "RAB/2026/12/0002",
        jobTitle: "Renovasi Dapur",
        completedDate: "2026-12-20",
        photos: [{ slot: "before", ext: "jpg", contentType: "image/jpeg", bytes: Buffer.from([0xff, 0xd8, 0xff]) }],
      },
      VALID_ENV,
    );
    expect(second.monthFolderId).toBe("1MonthFolderDes2026");
    expect(calls.filter((c) => c.url.includes("oauth2.googleapis.com"))).toHaveLength(0);
    expect(calls.filter((c) => c.method === "POST" && (c.body ?? "").includes("bapp-month"))).toHaveLength(0);
  });

  it("menghapus foto pertama dan folder BAPP bila unggahan foto kedua gagal (tanpa yatim di Drive)", async () => {
    const deleted: string[] = [];
    let uploadAttempt = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "tok-clean", expires_in: 3600 }), { status: 200 });
      }
      if (url.startsWith("https://www.googleapis.com/drive/v3/files?") && method === "GET") {
        return new Response(JSON.stringify({ files: [{ id: "1MonthFolderDes2026", name: "2026-12 (Desember 2026)" }] }), { status: 200 });
      }
      if (url.startsWith("https://www.googleapis.com/drive/v3/files?") && method === "POST") {
        return new Response(JSON.stringify({ id: "1JobFolderToRollback" }), { status: 200 });
      }
      if (url.startsWith("https://www.googleapis.com/upload/drive/v3/files?")) {
        uploadAttempt += 1;
        if (uploadAttempt === 1) return new Response(JSON.stringify({ id: "1FirstPhotoToRollback" }), { status: 200 });
        return new Response(JSON.stringify({ error: { message: "Quota exceeded" } }), { status: 403 });
      }
      if (method === "DELETE") {
        const id = url.split("/files/")[1]?.split("?")[0] ?? "";
        deleted.push(id);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    await expect(
      uploadBappPhotosToGoogleDrive(
        {
          propertyId: PROP,
          jobId: JOB,
          jobNumber: "WO/2026/12/0009",
          jobTitle: "Tes Rollback",
          completedDate: "2026-12-14",
          photos: [
            { slot: "before", ext: "jpg", contentType: "image/jpeg", bytes: Buffer.from([0xff, 0xd8, 0xff]) },
            { slot: "after", ext: "jpg", contentType: "image/jpeg", bytes: Buffer.from([0xff, 0xd8, 0xff]) },
          ],
        },
        VALID_ENV,
      ),
    ).rejects.toThrow("Quota exceeded");

    expect(deleted).toEqual(["1FirstPhotoToRollback", "1JobFolderToRollback"]);
  });

  it("downloadBappPhotoFromGoogleDrive memverifikasi appProperties propertyId & jobId sebelum mengirim byte gambar", async () => {
    let metaPayload: Record<string, unknown> = {
      id: "1DrivePhotoValid123",
      mimeType: "image/jpeg",
      trashed: false,
      appProperties: { propertyId: PROP, jobId: JOB, slot: "before" },
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "tok-dl", expires_in: 3600 }), { status: 200 });
      }
      if (url.includes("alt=media")) {
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { status: 200 });
      }
      return new Response(JSON.stringify(metaPayload), { status: 200 });
    }) as typeof fetch;

    const ok = await downloadBappPhotoFromGoogleDrive("1DrivePhotoValid123", PROP, JOB, VALID_ENV);
    expect(ok).not.toBeNull();
    expect(ok!.contentType).toBe("image/jpeg");
    expect(new Uint8Array(ok!.bytes)).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));

    // Mismatch jobId -> ditolak (null)
    expect(await downloadBappPhotoFromGoogleDrive("1DrivePhotoValid123", PROP, OTHER_JOB, VALID_ENV)).toBeNull();

    // Berkas bukan gambar atau dibuang -> ditolak (null)
    metaPayload = { ...metaPayload, mimeType: "application/pdf" };
    expect(await downloadBappPhotoFromGoogleDrive("1DrivePhotoValid123", PROP, JOB, VALID_ENV)).toBeNull();
    metaPayload = { id: "1DrivePhotoValid123", mimeType: "image/jpeg", trashed: true, appProperties: { propertyId: PROP, jobId: JOB } };
    expect(await downloadBappPhotoFromGoogleDrive("1DrivePhotoValid123", PROP, JOB, VALID_ENV)).toBeNull();
  });
});
