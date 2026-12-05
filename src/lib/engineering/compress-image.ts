/**
 * Foto dari kamera HP biasanya 3-8 MB. Diperkecil di peramban sebelum diunggah supaya kiriman tetap di bawah batas
 * Vercel (4,5 MB per permintaan) dan kuota transfer Supabase tidak cepat habis (kejadian 4 Des 2026).
 */
export async function compressImage(file: File, maxSide = 1600, quality = 0.82): Promise<File> {
  if (file.type && !file.type.startsWith("image/")) throw new Error("File yang dipilih bukan foto.");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Foto tidak bisa dibaca peramban. Pakai format JPG, PNG, atau WEBP.");
  }
  const canvas = document.createElement("canvas");
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Peramban tidak bisa memproses foto.");
    // PNG transparan berubah hitam saat diubah ke JPEG bila latar putih tidak digambar dulu.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw new Error("Foto gagal diperkecil.");
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}
