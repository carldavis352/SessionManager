// A file the owner chose, as base64 (to send in JSON).
export const base64Of = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
  reader.onerror = () => reject(new Error('This browser could not read it'));
  reader.readAsDataURL(file);
});
