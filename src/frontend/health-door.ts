// What a browser can offer to reach Apple Health: the app on this iPhone, or a code to scan.
// An iPad asks for the desktop page as a Mac and an Android tablet as Linux: touch points tell.

export function healthDoor(userAgent: string, touchPoints: number): "button" | "qr" | null {
  if (/iPhone|iPod/.test(userAgent)) return "button";
  if (/Android|iPad|Mobile/.test(userAgent)) return null;
  if (/Macintosh/.test(userAgent)) return touchPoints > 1 ? null : "qr";
  // A Chromebook says X11 too.
  if (/Windows NT|CrOS/.test(userAgent)) return "qr";
  return /X11/.test(userAgent) && touchPoints <= 1 ? "qr" : null;
}
