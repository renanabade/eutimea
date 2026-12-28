import { isNativeApp } from "./native";

export async function saveDownload(blob: Blob, filename: string) {
  if (!isNativeApp()) {
    const url = URL.createObjectURL(blob),
      link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return;
  }
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([
    import("@capacitor/filesystem"),
    import("@capacitor/share"),
  ]);
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]!);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  const file = `${crypto.randomUUID()}-${filename.replace(/[^A-Za-z0-9._-]/g, "_")}`;
  const { uri } = await Filesystem.writeFile({ path: file, directory: Directory.Cache, data });
  try {
    await Share.share({ url: uri, title: filename });
  } finally {
    await Filesystem.deleteFile({ path: file, directory: Directory.Cache }).catch(() => {});
  }
}
