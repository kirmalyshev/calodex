// What a browser can offer to reach Apple Health: the app on this iPhone, or a code to scan.
// An iPad asks for the desktop page as a Mac, so touch points tell them apart.

export function healthDoor(userAgent: string, touchPoints: number): "button" | "qr" | null {
  if (/iPhone|iPod/.test(userAgent)) return "button";
  if (/Android|iPad|Mobile/.test(userAgent)) return null;
  if (/Macintosh/.test(userAgent)) return touchPoints > 1 ? null : "qr";
  return /Windows NT|X11|CrOS/.test(userAgent) ? "qr" : null;
}
