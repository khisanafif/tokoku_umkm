/**
 * Client-side image compression utility for UMKM product photos & static QRIS images.
 * Converts any phone/desktop JPEG, PNG, or WebP photo into a compact (<250 KB)
 * data:image/jpeg or data:image/webp URL so UMKM owners can upload photos directly
 * without configuring external CDN/S3 buckets.
 */
export async function compressImageFileToDataUrl(
  file: File,
  options?: { maxDimension?: number; quality?: number; maxChars?: number }
): Promise<string> {
  const maxDim = options?.maxDimension ?? 640;
  const quality = options?.quality ?? 0.78;
  const maxChars = options?.maxChars ?? 360_000;

  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
    throw new Error('Format file tidak didukung. Pilih foto JPG, PNG, atau WebP.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Gagal membaca file gambar.'));
      el.src = objectUrl;
    });

    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const targetW = Math.max(1, Math.round(img.width * scale));
    const targetH = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Browser tidak mendukung kompresi gambar Canvas.');
    }

    // Fill white background so transparent PNGs stay clean when saved as JPEG
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    let dataUrl = canvas.toDataURL('image/webp', quality);
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = canvas.toDataURL('image/jpeg', quality);
    }
    if (dataUrl.length > maxChars) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.6);
    }
    if (dataUrl.length > maxChars) {
      throw new Error('Ukuran gambar masih terlalu besar setelah kompresi. Pilih foto yang lebih kecil.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function normalizeWaPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  return digits;
}
