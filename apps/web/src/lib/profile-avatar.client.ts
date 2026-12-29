export async function prepareAvatar(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5_000_000) {
    throw new Error('Choose a JPEG, PNG or WebP image under 5 MB.');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const size = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 160;
    const ctx = canvas.getContext('2d');
    if (!ctx || !size) throw new Error('Could not read this image.');
    ctx.fillStyle = '#f5f4f7';
    ctx.fillRect(0, 0, 160, 160);
    ctx.drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size, 0, 0, 160, 160);
    const avatar = canvas.toDataURL('image/jpeg', 0.78);
    if (avatar.length > 32_000) throw new Error('This image is too detailed. Choose another photo.');
    return avatar;
  } finally {
    bitmap.close();
  }
}
