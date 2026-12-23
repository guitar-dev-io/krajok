// Saves what the display shows of a program's largest window: swiftc look.swift -o look; look <pid> <file.png>. For dev/e2e_native.js.
import Cocoa
let pid = Int(CommandLine.arguments[1])!
let l = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as! [[String: Any]]
for w in l.sorted(by: { a, b in ((a["kCGWindowBounds"] as! [String: Any])["Height"] as! Double) > ((b["kCGWindowBounds"] as! [String: Any])["Height"] as! Double) }) where w["kCGWindowOwnerPID"] as? Int == pid && w["kCGWindowLayer"] as? Int == 0 {
  let b = w["kCGWindowBounds"] as! [String: Any]; if (w["kCGWindowName"] as? String ?? "") == "" { continue }
  let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture"); p.arguments = ["-x", "-o", "-l\(w["kCGWindowNumber"]!)", CommandLine.arguments[2]]; try! p.run(); p.waitUntilExit(); break
}
