const { spawn } = require("node:child_process");
const { win32: path } = require("node:path");
const { cleanName } = require("./map");

// Windows PowerShell ships with the .NET Framework UI Automation client. Keep
// it out of Electron's UI thread: a single provider call can block indefinitely.
// This entire command is constant. Only a PID, window token, point and (after
// verifying the response) a fixed acknowledgement ever travel over stdin.
const script = String.raw`
$ErrorActionPreference = 'Stop'
$writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
$writer.AutoFlush = $true
# Use the installed .NET Framework's WPF assemblies directly. A name-only
# Add-Type can spend the entire input deadline searching for a module.
$wpf = [IO.Path]::Combine([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory(), 'WPF')
$references = foreach ($lib in 'WindowsBase', 'UIAutomationTypes', 'UIAutomationClient') {
  $file = [IO.Path]::Combine($wpf, $lib + '.dll')
  [void][Reflection.Assembly]::LoadFrom($file)
  $file
}
Import-Module -Name ([IO.Path]::Combine($PSHOME, 'Modules', 'Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Utility.psd1'))
Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Windows;
using System.Windows.Automation;

public sealed class ControlInfo {
  public string id, role, name, win;
  public bool? selected;
  public double x, y, width, height;

  public bool Same(ControlInfo other) {
    return other != null && selected == other.selected && id == other.id && role == other.role && name == other.name &&
      x == other.x && y == other.y && width == other.width && height == other.height;
  }
}

public sealed class BrowserTab {
  public string id, name;
  public bool selected;
  public int[] header, close;
}

public sealed class ActiveWindow {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, int flags);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Pixel point);
  delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out WinRect rect);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);
  struct Pixel { public int x, y; }
  struct WinRect { public int left, top, right, bottom; }

  public string window;
  public List<ControlInfo> controls = new List<ControlInfo>();
  readonly IntPtr handle;
  readonly int owner, self;
  AutomationElement root;
  readonly CacheRequest cache = new CacheRequest();
  readonly TreeWalker walker = TreeWalker.ControlViewWalker;
  readonly Stopwatch timer = Stopwatch.StartNew();
  int remaining = 512;
  int walkLimitMs = 600;
  AutomationElement target;

  static string Identity(AutomationElement element, string prefix) {
    int[] id = element.GetRuntimeId();
    if (id == null || id.Length == 0) throw new InvalidOperationException();
    using (var sha = SHA256.Create()) {
      var bytes = Encoding.UTF8.GetBytes(prefix + ":" + String.Join(".", id));
      return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }
  }

  void Init(IntPtr hwnd, int pid) {
    root = AutomationElement.FromHandle(hwnd);
    if (root.Current.ProcessId == self || root.Current.IsPassword || root.Current.IsOffscreen)
      throw new InvalidOperationException();
    using (var app = Process.GetProcessById(pid))
      window = Identity(root, pid + ":" + app.StartTime.Ticks + ":" + hwnd);
    cache.Add(AutomationElement.ControlTypeProperty);
    cache.Add(AutomationElement.ProcessIdProperty);
    cache.Add(AutomationElement.IsPasswordProperty);
    cache.Add(AutomationElement.IsOffscreenProperty);
    cache.Add(AutomationElement.IsEnabledProperty);
    cache.Add(AutomationElement.BoundingRectangleProperty);
  }

  public ActiveWindow(int self) {
    this.self = self;
    // PER_MONITOR_AWARE_V2 keeps the native hit test in UIA physical pixels.
    if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
      throw new InvalidOperationException();
    handle = GetForegroundWindow();
    GetWindowThreadProcessId(handle, out owner);
    if (self <= 0 || owner == self || owner <= 0 || !Active()) throw new InvalidOperationException();
    Init(handle, owner);
  }

  ActiveWindow(int self, IntPtr hwnd, int pid) {
    this.self = self;
    handle = hwnd;
    owner = pid;
    Init(hwnd, pid);
  }

  public static ActiveWindow FromPoint(int self, int px, int py) {
    if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
      throw new InvalidOperationException();
    var hwnd = WindowFromPoint(new Pixel { x = px, y = py });
    if (hwnd == IntPtr.Zero) throw new InvalidOperationException();
    var rootHwnd = GetAncestor(hwnd, 2 /* GA_ROOT */);
    int pid;
    if (rootHwnd == IntPtr.Zero || GetWindowThreadProcessId(rootHwnd, out pid) == 0 ||
        self <= 0 || pid <= 0 || pid == self ||
        !IsWindowVisible(rootHwnd) || !IsWindowEnabled(rootHwnd) || IsIconic(rootHwnd))
      throw new InvalidOperationException();
    return new ActiveWindow(self, rootHwnd, pid);
  }

  public static ActiveWindow Desktop(int self) {
    if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
      throw new InvalidOperationException();
    var candidates = new List<KeyValuePair<IntPtr, int>>();
    var seenHwnd = new HashSet<IntPtr>();
    Action<IntPtr> addCandidate = (hwnd) => {
      if (hwnd == IntPtr.Zero || candidates.Count >= 10) return;
      var rootHwnd = GetAncestor(hwnd, 2 /* GA_ROOT */);
      if (rootHwnd == IntPtr.Zero || !seenHwnd.Add(rootHwnd)) return;
      int pid;
      if (GetWindowThreadProcessId(rootHwnd, out pid) == 0 || self <= 0 || pid <= 0 || pid == self) return;
      if (!IsWindowVisible(rootHwnd) || !IsWindowEnabled(rootHwnd) || IsIconic(rootHwnd)) return;
      int cloaked;
      if (DwmGetWindowAttribute(rootHwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return;
      WinRect rect;
      if (!GetWindowRect(rootHwnd, out rect)) return;
      if (rect.right - rect.left < 120 || rect.bottom - rect.top < 80) return;
      candidates.Add(new KeyValuePair<IntPtr, int>(rootHwnd, pid));
    };
    addCandidate(GetForegroundWindow());
    EnumWindows((hwnd, _) => {
      addCandidate(hwnd);
      return candidates.Count < 10;
    }, IntPtr.Zero);
    ActiveWindow primary = null;
    var seenIds = new HashSet<string>();
    foreach (var entry in candidates) {
      if (primary == null) {
        try {
          var w = new ActiveWindow(self, entry.Key, entry.Value);
          w.remaining = 260;
          w.walkLimitMs = 300;
          w.Walk();
          foreach (var row in w.controls) seenIds.Add(row.id);
          primary = w;
        } catch {}
        continue;
      }
      if (primary.controls.Count >= 96 || primary.timer.ElapsedMilliseconds >= 1500) break;
      try {
        var w = new ActiveWindow(self, entry.Key, entry.Value);
        w.remaining = 180;
        w.walkLimitMs = 220;
        w.Walk();
        foreach (var row in w.controls) {
          if (primary.controls.Count >= 96) break;
          if (seenIds.Add(row.id)) {
            if (w.window != primary.window) row.win = w.window;
            primary.controls.Add(row);
          }
        }
      } catch {}
    }
    if (primary == null) throw new InvalidOperationException();
    return primary;
  }

  public bool Visible() {
    int pid;
    return handle != IntPtr.Zero &&
      GetWindowThreadProcessId(handle, out pid) != 0 && pid == owner &&
      IsWindowVisible(handle) && IsWindowEnabled(handle) && !IsIconic(handle);
  }

  public bool Active() {
    return GetForegroundWindow() == handle && Visible();
  }

  bool Allowed(AutomationElement element) {
    var info = element.Cached;
    var type = info.ControlType;
    return info.ProcessId > 0 && info.ProcessId != self && info.IsEnabled && !info.IsPassword && !info.IsOffscreen &&
      type != ControlType.Spinner && type != ControlType.Window;
  }

  // Text fields (a search box, an address bar) are listed by name only. Never
  // look inside them: their children can hold typed text or suggestions.
  static bool Field(ControlType type) {
    return type == ControlType.Edit || type == ControlType.ComboBox;
  }

  static string Role(ControlType type) {
    if (Field(type)) return "field";
    if (type == ControlType.Button) return "button";
    if (type == ControlType.Hyperlink) return "link";
    if (type == ControlType.CheckBox) return "checkbox";
    if (type == ControlType.TabItem) return "tab";
    if (type == ControlType.RadioButton) return "radio";
    if (type == ControlType.MenuItem) return "menuitem";
    if (type == ControlType.ListItem || type == ControlType.TreeItem) return "listitem";
    return null;
  }

  // Compact rich-text composers (e.g. WhatsApp/Slack/Discord message boxes)
  // are often exposed as ControlType.Document instead of Edit. Never classify
  // full webpages as fields.
  static bool CompactEditableDocument(AutomationElement el, ControlType type, Rect box) {
    if (type != ControlType.Document || box.Width < 40 || box.Height < 14 || box.Height > 180)
      return false;
    try {
      if (!(bool)el.GetCurrentPropertyValue(AutomationElement.IsKeyboardFocusableProperty))
        return false;
      return (bool)el.GetCurrentPropertyValue(AutomationElement.IsValuePatternAvailableProperty) ||
        (bool)el.GetCurrentPropertyValue(AutomationElement.IsTextPatternAvailableProperty);
    } catch { return false; }
  }

  static string CleanLine(string raw) {
    if (String.IsNullOrWhiteSpace(raw)) return null;
    var sb = new StringBuilder(raw.Length);
    bool space = false;
    foreach (char ch in raw) {
      if ((ch >= '\u200b' && ch <= '\u200f') || ch == '\ufeff') continue;
      if (ch == ' ' || ch == '\t') {
        if (!space && sb.Length > 0) { sb.Append(' '); space = true; }
      } else {
        sb.Append(ch);
        space = false;
      }
    }
    string cleaned = sb.ToString().Trim();
    return String.IsNullOrEmpty(cleaned) ? null : cleaned;
  }

  static string CleanUiaName(string raw, bool isListItem) {
    if (String.IsNullOrWhiteSpace(raw)) return null;
    if (!isListItem) {
      if (raw.IndexOf('\r') >= 0 || raw.IndexOf('\n') >= 0) return null;
      string single = CleanLine(raw);
      return single != null && single.Length <= 96 ? single : null;
    }
    var kept = new List<string>();
    foreach (var part in raw.Split(new char[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)) {
      string line = CleanLine(part);
      if (line == null) continue;
      if (kept.Count > 0 && (
        line.IndexOf("://", StringComparison.OrdinalIgnoreCase) >= 0 ||
        line.IndexOf("www.", StringComparison.OrdinalIgnoreCase) >= 0 ||
        line.IndexOf('@') >= 0 ||
        System.Text.RegularExpressions.Regex.IsMatch(line, @"(?:\d[ -]?){6}")
      )) continue;
      kept.Add(line);
    }
    if (kept.Count == 0) return null;
    string cleaned = String.Join(" ", kept).Trim();
    if (cleaned.Length > 96) cleaned = cleaned.Substring(0, 96).Trim();
    return cleaned.Length > 0 ? cleaned : null;
  }

  AutomationElement Hit(int x, int y) {
    var hwnd = WindowFromPoint(new Pixel { x = x, y = y });
    if (hwnd == IntPtr.Zero || GetAncestor(hwnd, 2 /* GA_ROOT */) != handle) return null;
    var element = AutomationElement.FromPoint(new Point(x, y));
    // A button's caption or icon can be the deepest element at its center.
    for (int i = 0; i < 4 && element != null; i++) {
      var type = element.Current.ControlType;
      if (type != ControlType.Text && type != ControlType.Image) return element;
      element = walker.GetParent(element);
    }
    return null;
  }

  // Chrome often answers a hit test with a page container (a Group or the
  // Document) instead of the control under the point. Accept a container
  // only when it actually holds the element. Another control on top still
  // fails, and the click point is probed again just before input.
  bool Covers(AutomationElement hit, AutomationElement element) {
    if (Automation.Compare(element, hit)) return true;
    if (Role(hit.Current.ControlType) != null) return false;
    var e = element;
    for (int i = 0; i < 40 && e != null; i++) {
      e = walker.GetParent(e);
      if (e == null) return false;
      if (Automation.Compare(e, hit)) return true;
      if (Automation.Compare(e, root)) return false;
    }
    return false;
  }

  // Find the smallest listed control under the point inside a container that
  // a coarse hit test returned. Only branches containing the point are read.
  AutomationElement Under(AutomationElement container, int x, int y) {
    var point = new Point(x, y);
    var stack = new Stack<KeyValuePair<AutomationElement, int>>();
    stack.Push(new KeyValuePair<AutomationElement, int>(container.GetUpdatedCache(cache), 0));
    AutomationElement best = null;
    double area = Double.MaxValue;
    int budget = 600;
    while (stack.Count > 0 && budget > 0 && timer.ElapsedMilliseconds < 900) {
      var pair = stack.Pop();
      if (pair.Value >= 32) continue;
      for (var c = walker.GetFirstChild(pair.Key, cache); c != null && budget-- > 0;
           c = walker.GetNextSibling(c, cache)) {
        var info = c.Cached;
        var box = info.BoundingRectangle;
        if (box.IsEmpty || !box.Contains(point) || !Allowed(c)) continue;
        if (Role(info.ControlType) != null && box.Width * box.Height < area) {
          best = c;
          area = box.Width * box.Height;
        }
        if (!Field(info.ControlType))
          stack.Push(new KeyValuePair<AutomationElement, int>(c, pair.Value + 1));
      }
    }
    return best;
  }

  ControlInfo Read(AutomationElement element) {
    var info = element.Cached;
    var box = info.BoundingRectangle;
    string role = Role(info.ControlType);
    if (role == null && !box.IsEmpty && CompactEditableDocument(element, info.ControlType, box))
      role = "field";
    if (role == null || box.IsEmpty || box.Width < 1 || box.Height < 1) return null;
    int x = checked((int)Math.Floor(box.X + box.Width / 2));
    int y = checked((int)Math.Floor(box.Y + box.Height / 2));
    var hit = Hit(x, y);
    if (hit == null || !Covers(hit, element)) return null;
    if (role == "button" && (bool)element.GetCurrentPropertyValue(AutomationElement.IsTogglePatternAvailableProperty))
      role = "switch";
    // Never cache Name across the tree or inspect text/value patterns.
    string name = CleanUiaName(element.Current.Name, role == "listitem");
    if (name == null) return null;
    bool? state = null;
    if (role == "switch" || role == "checkbox") {
      object toggle = element.GetCurrentPropertyValue(TogglePattern.ToggleStateProperty, true);
      if (toggle is ToggleState && (ToggleState)toggle != ToggleState.Indeterminate)
        state = (ToggleState)toggle == ToggleState.On;
    } else if (role == "tab" || role == "radio") {
      object selected = element.GetCurrentPropertyValue(SelectionItemPattern.IsSelectedProperty, true);
      if (selected is bool) state = (bool)selected;
    }
    return new ControlInfo {
      selected = state,
      id = Identity(element, info.ProcessId.ToString()), role = role, name = name,
      x = box.X, y = box.Y, width = box.Width, height = box.Height
    };
  }

  bool Done() {
    return remaining <= 0 || timer.ElapsedMilliseconds >= walkLimitMs || controls.Count >= 96;
  }

  public void Walk() { Visit(root, 0); }

  public void WalkNearby(int px, int py, int radius) {
    var searchArea = new Rect(px - radius, py - radius, radius * 2, radius * 2);
    var seen = new HashSet<string>();
    var stack = new Stack<AutomationElement>();
    stack.Push(root.GetUpdatedCache(cache));
    int budget = 2500;
    while (stack.Count > 0 && budget-- > 0 && timer.ElapsedMilliseconds < 650 && controls.Count < 80) {
      var cur = stack.Pop();
      for (var c = walker.GetFirstChild(cur, cache);
           c != null && budget-- > 0 && controls.Count < 80;
           c = walker.GetNextSibling(c, cache)) {
        var info = c.Cached;
        var box = info.BoundingRectangle;
        if (box.IsEmpty || !box.IntersectsWith(searchArea) || !Allowed(c)) continue;
        string role = Role(info.ControlType);
        if (role == null && CompactEditableDocument(c, info.ControlType, box))
          role = "field";
        if (role != null && box.Width >= 1 && box.Height >= 1) {
          try {
            if (role == "button" && (bool)c.GetCurrentPropertyValue(AutomationElement.IsTogglePatternAvailableProperty))
              role = "switch";
            // Never cache Name across the tree or inspect text/value patterns.
            string name = CleanUiaName(c.Current.Name, role == "listitem");
            if (name != null) {
              string id = Identity(c, info.ProcessId.ToString());
              if (seen.Add(id)) {
                bool? state = null;
                if (role == "switch" || role == "checkbox") {
                  object toggle = c.GetCurrentPropertyValue(TogglePattern.ToggleStateProperty, true);
                  if (toggle is ToggleState && (ToggleState)toggle != ToggleState.Indeterminate)
                    state = (ToggleState)toggle == ToggleState.On;
                } else if (role == "tab" || role == "radio") {
                  object selected = c.GetCurrentPropertyValue(SelectionItemPattern.IsSelectedProperty, true);
                  if (selected is bool) state = (bool)selected;
                }
                controls.Add(new ControlInfo {
                  selected = state,
                  id = id, role = role, name = name,
                  x = box.X, y = box.Y, width = box.Width, height = box.Height
                });
              }
            }
          } catch {}
        }
        if (!Field(info.ControlType)) stack.Push(c);
      }
    }
  }

  // Only the browser's own tab strip is eligible. Never descend into a
  // document, where a page could expose an identical-looking tab control.
  AutomationElement Strip(AutomationElement parent, int depth) {
    if (depth >= 24) return null;
    for (var c = walker.GetFirstChild(parent, cache); c != null; c = walker.GetNextSibling(c, cache)) {
      if (--remaining <= 0) throw new InvalidOperationException();
      var type = c.Cached.ControlType;
      if (!Allowed(c) || type == ControlType.Document || type == ControlType.ToolBar ||
          type == ControlType.Button || Field(type)) continue;
      if (type == ControlType.Tab) return c;
      var found = Strip(c, depth + 1);
      if (found != null) return found;
    }
    return null;
  }

  static int[] Center(AutomationElement el) {
    var r = el.Cached.BoundingRectangle;
    if (r.IsEmpty || r.Width < 3 || r.Height < 3) return null;
    return new int[] { (int)(r.X + r.Width/2), (int)(r.Y + r.Height/2) };
  }

  public List<BrowserTab> Tabs(string probe, bool header) {
    if (String.IsNullOrEmpty(probe)) probe = null;
    var tabs = new List<BrowserTab>();
    var strip = Strip(root, 0);
    if (strip == null) return tabs;
    cache.Add(SelectionItemPattern.IsSelectedProperty);
    cache.Add(AutomationElement.NameProperty);
    cache.TreeScope = TreeScope.Subtree;
    var items = strip.GetUpdatedCache(cache).CachedChildren;
    foreach (AutomationElement tab in items) {
      if (tab.Cached.ControlType != ControlType.TabItem) continue;
      var row = new BrowserTab {
        id = Identity(tab, window), name = tab.Cached.Name,
        selected = true.Equals(tab.GetCachedPropertyValue(SelectionItemPattern.IsSelectedProperty)),
        header = Allowed(tab) ? Center(tab) : null
      };
      tabs.Add(row);
      if (row.header == null || (probe != null && probe != row.id)) continue;
      if (header) {
        var p = row.header;
        var top = Hit(p[0], p[1]);
        if (top == null || !Automation.Compare(top, tab)) row.header = null;
        continue;
      }
      foreach (AutomationElement button in tab.CachedChildren) {
        if (button.Cached.ControlType != ControlType.Button || !Allowed(button)) continue;
        var name = button.Cached.Name.Trim().ToLowerInvariant();
        if (name != "close" && name != "close tab" && name != "बंद करें" && name != "टैब बंद करें") continue;
        var p = Center(button);
        if (p == null || !tab.Cached.BoundingRectangle.Contains(new Point(p[0],p[1]))) continue;
        if (probe != null) {
          var top = Hit(p[0],p[1]);
          if (top == null || !Automation.Compare(top, button)) continue;
        }
        row.close = p;
        break;
      }
    }
    return tabs;
  }
  // Only inspect browser chrome. Never search a web document for a button
  // with the same name. A center hit must resolve to this exact control.
  public int[] NewTab() {
    var queue = new Queue<AutomationElement>();
    queue.Enqueue(root);
    while (queue.Count > 0 && remaining > 0) {
      var parent = queue.Dequeue();
      for (var el = walker.GetFirstChild(parent,cache); el != null; el = walker.GetNextSibling(el,cache)) {
        if (--remaining <= 0) return null;
        var type = el.Cached.ControlType;
        if (!Allowed(el) || type == ControlType.Document || type == ControlType.TabItem ||
            type == ControlType.Menu || type == ControlType.MenuItem || Field(type)) continue;
        if (type != ControlType.Button) { queue.Enqueue(el); continue; }
        var name = (el.Current.Name ?? "").Trim().ToLowerInvariant();
        if (name != "new tab" && name != "open a new tab" && name != "open new tab" &&
            name != "new tab (ctrl+t)" && name != "नया टैब" && name != "नया टैब खोलें") continue;
        var p = Center(el);
        if (p == null) continue;
        var top = Hit(p[0],p[1]);
        if (top != null && Automation.Compare(top, el)) return p;
      }
    }
    return null;
  }

  void Visit(AutomationElement parent, int depth) {
    if (depth >= 32 || Done()) return;
    var node = walker.GetFirstChild(parent, cache);
    while (node != null && !Done()) {
      remaining--;
      if (Allowed(node)) {
        var row = Read(node);
        if (row != null) controls.Add(row);
        if (!Field(node.Cached.ControlType)) Visit(node, depth + 1);
      }
      if (Done()) return;
      node = walker.GetNextSibling(node, cache);
    }
  }

  public void Probe(int x, int y, bool requireInvoke = false) {
    var hit = Hit(x, y);
    if (hit == null) return;
    if (Role(hit.Current.ControlType) == null) {
      var child = Under(hit, x, y);
      if (child != null) {
        hit = child;
      } else {
        var pt = new Point(x, y);
        var cur = hit;
        AutomationElement matched = null;
        for (int i = 0; i < 8 && cur != null; i++) {
          cur = walker.GetParent(cur);
          if (cur == null || Automation.Compare(cur, root)) break;
          var info = cur.GetUpdatedCache(cache).Cached;
          if (Role(info.ControlType) != null && !info.BoundingRectangle.IsEmpty && info.BoundingRectangle.Contains(pt)) {
            matched = cur;
            break;
          }
        }
        if (matched == null) return;
        hit = matched;
      }
    }
    var node = hit.GetUpdatedCache(cache);
    var ancestor = node;
    for (int depth = 0; depth < 32 && ancestor != null; depth++) {
      if (!Allowed(ancestor)) return;
      ancestor = walker.GetParent(ancestor, cache);
      if (ancestor != null && Automation.Compare(ancestor, root)) {
        var row = Read(node);
        object pattern;
        if (row != null && (!requireInvoke || row.role != "button" ||
            node.TryGetCurrentPattern(InvokePattern.Pattern, out pattern))) {
          target = node;
          controls.Add(row);
        }
        return;
      }
    }
  }

  public bool Press() {
    object pattern;
    if (target == null || controls.Count != 1 || controls[0].role != "button" ||
        !target.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) return false;
    var current = target.GetUpdatedCache(cache);
    if (!Allowed(current) || !controls[0].Same(Read(current)) ||
        !current.Current.IsEnabled || !Active()) return false;
    ((InvokePattern)pattern).Invoke();
    return true;
  }
}
'@
$line = [Console]::ReadLine()
if ($null -eq $line) { exit 0 }
$request = ConvertFrom-Json -InputObject $line
if ($request.tabs -or $request.lookup) {
  while ($null -ne $request) {
    try {
      if ($request.lookup) {
        if ($request.desktop) {
          $view = [ActiveWindow]::Desktop([int]$request.self)
        } elseif ($request.nearby) {
          $view = [ActiveWindow]::FromPoint([int]$request.self, [int]$request.x, [int]$request.y)
          $view.WalkNearby([int]$request.x, [int]$request.y, [int]$request.radius)
          if (!$view.Visible()) { throw 'changed' }
        } elseif ($request.window) {
          $view = $null
          $fromPoint = $false
          try { $view = [ActiveWindow]::new([int]$request.self) } catch {}
          if ($null -eq $view -or $request.window -cne $view.window) {
            $view = [ActiveWindow]::FromPoint([int]$request.self, [int]$request.x, [int]$request.y)
            $fromPoint = $true
          }
          if ($request.window -cne $view.window) { throw 'changed' }
          $view.Probe([int]$request.x, [int]$request.y)
          if ($fromPoint) { if (!$view.Visible()) { throw 'changed' } } elseif (!$view.Active()) { throw 'changed' }
        } else {
          $view = [ActiveWindow]::new([int]$request.self)
          $view.Walk()
          if (!$view.Active()) { throw 'changed' }
        }
        $writer.WriteLine((ConvertTo-Json -InputObject $view -Depth 4 -Compress))
      } else {
        $view = [ActiveWindow]::new([int]$request.self)
        $newTab = $null
        if ($request.probe -eq "new-tab") { $newTab = $view.NewTab() }
        $tabs = $view.Tabs($request.probe, $request.header)
        if (!$view.Active()) { throw 'changed' }
        $writer.WriteLine((ConvertTo-Json -InputObject @{window=$view.window; tabs=$tabs; newTab=$newTab} -Depth 5 -Compress))
      }
    } catch { $writer.WriteLine('null') }
    $line = [Console]::ReadLine()
    if ($null -eq $line) { exit 0 }
    $request = ConvertFrom-Json -InputObject $line
  }
}
if ($request.desktop) {
  $view = [ActiveWindow]::Desktop([int]$request.self)
  $writer.WriteLine((ConvertTo-Json -InputObject $view -Depth 4 -Compress))
  exit 0
}
if ($request.nearby) {
  $view = [ActiveWindow]::FromPoint([int]$request.self, [int]$request.x, [int]$request.y)
  $view.WalkNearby([int]$request.x, [int]$request.y, [int]$request.radius)
  if (!$view.Visible()) { exit 1 }
  $writer.WriteLine((ConvertTo-Json -InputObject $view -Depth 4 -Compress))
  exit 0
}
if ($request.window -and !$request.press) {
  $view = $null
  $fromPoint = $false
  try { $view = [ActiveWindow]::new([int]$request.self) } catch {}
  if ($null -eq $view -or $request.window -cne $view.window) {
    $view = [ActiveWindow]::FromPoint([int]$request.self, [int]$request.x, [int]$request.y)
    $fromPoint = $true
  }
  if ($request.window -cne $view.window) { exit 1 }
  $view.Probe([int]$request.x, [int]$request.y)
  if ($fromPoint) { if (!$view.Visible()) { exit 1 } } elseif (!$view.Active()) { exit 1 }
  $writer.WriteLine((ConvertTo-Json -InputObject $view -Depth 4 -Compress))
  exit 0
}
$view = [ActiveWindow]::new($request.self)
if ($request.window) {
  if ($request.window -cne $view.window) { exit 1 }
  $view.Probe($request.x, $request.y, [bool]$request.press)
} else {
  $view.Walk()
}
if (!$view.Active()) { exit 1 }
$writer.WriteLine((ConvertTo-Json -InputObject $view -Depth 4 -Compress))
if ($request.press -and [Console]::ReadLine() -ceq 'invoke') {
  $writer.WriteLine($view.Press().ToString().ToLowerInvariant())
}
`;

const roles = new Set([
  "button",
  "link",
  "tab",
  "checkbox",
  "radio",
  "menuitem",
  "listitem",
  "switch",
  "field",
]);
const token = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function item(value) {
  if (!value) return null;
  const { id, name, role, x, y, width, height } = value;
  if (
    !token(id) ||
    !roles.has(role) ||
    !cleanName(name) ||
    ![x, y, width, height].every(
      (n) => Number.isFinite(n) && Math.abs(n) <= 1_000_000,
    ) ||
    width < 1 ||
    height < 1
  )
    return null;
  const result = { id, name, role, x, y, width, height };
  if (typeof value.selected === "boolean") result.selected = value.selected;
  return result;
}

function snapshotData(value) {
  if (
    !token(value?.window) ||
    !Array.isArray(value.controls) ||
    value.controls.length > 96
  )
    return null;
  const controls = [];
  for (const raw of value.controls) {
    const mapped = item(raw);
    if (!mapped) continue;
    if (token(raw?.win) && raw.win !== value.window) mapped.win = raw.win;
    controls.push(mapped);
  }
  if (new Set(controls.map((c) => c.id)).size !== controls.length) return null;
  return { window: value.window, controls };
}

function sameTarget(reply, window, expected) {
  if (
    reply?.window !== window ||
    !Array.isArray(reply.controls) ||
    reply.controls.length !== 1
  )
    return false;
  const current = item(reply.controls[0]);
  return (
    current &&
    Object.keys(expected).every((key) => current[key] === expected[key])
  );
}

function openHelper(start) {
  const { SystemRoot = "C:\\Windows", TEMP, TMP } = process.env;
  const dir = path.join(SystemRoot, "System32", "WindowsPowerShell", "v1.0");
  return start(
    path.join(dir, "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Mta", "-Command", script],
    {
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      cwd: dir,
      env: {
        SystemRoot,
        WINDIR: SystemRoot,
        TEMP,
        TMP,
        // PowerShell and the .NET compiler need their normal per-user cache
        // directories. Keep provider keys and third-party module paths out.
        USERPROFILE: process.env.USERPROFILE,
        APPDATA: process.env.APPDATA,
        LOCALAPPDATA: process.env.LOCALAPPDATA,
        ProgramData: process.env.ProgramData,
        ProgramFiles: process.env.ProgramFiles,
        ComSpec: path.join(SystemRoot, "System32", "cmd.exe"),
        PATH: [path.join(SystemRoot, "System32"), SystemRoot, dir].join(";"),
        PSModulePath: path.join(dir, "Modules"),
      },
    },
  );
}

function createAdapter(start = process.platform === "win32" && spawn, reader) {
  function run(method, options) {
    const { window, control, signal, check, point } = options ?? {};
    const desktop = method === "desktop",
      reading = method === "snapshot" || desktop,
      nearby = method === "nearby",
      press = method === "press";
    const failure = reading || nearby ? null : false;
    if (!start || signal?.aborted) return Promise.resolve(failure);
    const request = { self: process.pid };
    let expected;
    if (desktop) {
      request.desktop = true;
    } else if (nearby) {
      const { point, radius = 260 } = options ?? {};
      if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y))
        return Promise.resolve(null);
      request.nearby = true;
      request.x = Math.round(point.x);
      request.y = Math.round(point.y);
      request.radius = Math.max(40, Math.min(600, Math.round(radius)));
    } else if (!reading) {
      expected = item(control);
      if (!token(window) || !expected || (press && expected.role !== "button"))
        return Promise.resolve(false);
      request.window = window;
      request.x = Math.floor(expected.x + expected.width / 2);
      request.y = Math.floor(expected.y + expected.height / 2);
      if (method === "matches" && point) {
        if (!Number.isInteger(point.x) || !Number.isInteger(point.y))
          return Promise.resolve(false);
        request.x = point.x;
        request.y = point.y;
      }
      request.press = press;
    }
    if (reader && !press) {
      return reader
        .query(
          { ...request, lookup: true },
          signal,
          reading ? 4000 : nearby ? 3000 : 2400,
        )
        .then((reply) =>
          signal?.aborted
            ? failure
            : reading || nearby
              ? snapshotData(reply)
              : sameTarget(reply, window, expected),
        );
    }

    return new Promise((resolve) => {
      let child,
        buffer = "",
        checking = false,
        confirmed = false,
        result,
        done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (child?.exitCode === null) child.kill();
        resolve(value);
      };
      const cancel = () => finish(failure);
      // PowerShell and the UIA compile take over a second on a cold start.
      // Reads may wait longer. An activation keeps its short deadline.
      const timeout = press ? 1850 : reading ? 4000 : 3000,
        deadline = performance.now() + timeout;
      const timer = setTimeout(cancel, timeout);
      try {
        child = openHelper(start);
        signal?.addEventListener("abort", cancel, { once: true });
        child.once("error", cancel);
        child.stdin.once("error", cancel);
        child.stdout.once("error", cancel);
        child.once("close", (code) =>
          finish(
            code === 0 && result !== undefined && !buffer && !signal?.aborted
              ? result
              : failure,
          ),
        );
        child.stdout.setEncoding("utf8").on("data", async (chunk) => {
          if (done) return;
          buffer += chunk;
          if (checking || buffer.length > 96 * 1024 || result !== undefined)
            return cancel();
          if (!buffer.includes("\n")) return;
          try {
            const reply = JSON.parse(buffer);
            buffer = "";
            if (reading || nearby) return (result = snapshotData(reply));
            if (confirmed) return (result = reply === true);
            if (signal?.aborted || !sameTarget(reply, window, expected))
              return cancel();
            if (!press) return (result = true);

            // A user may take over while PowerShell or a provider starts.
            if (check) {
              checking = true;
              if ((await check()) === false) return cancel();
              checking = false;
            }
            if (done || signal?.aborted || performance.now() >= deadline)
              return cancel();
            confirmed = true;
            child.stdin.end("invoke\n");
          } catch {
            cancel();
          }
        });
        const line = JSON.stringify(request) + "\n";
        if (press) child.stdin.write(line);
        else child.stdin.end(line);
      } catch {
        cancel();
      }
    });
  }
  return {
    snapshot: (options) => run("snapshot", options),
    desktop: (options) => run("desktop", options),
    nearby: (options) => run("nearby", options),
    matches: (options) => run("matches", options),
    press: (options) => run("press", options),
  };
}

// Start compilation on a partial utterance, without inspecting any window.
// Keep the reader warm for consecutive tabs. It never issues input itself.
function tabReader() {
  let child, pending, timer;
  function stop() {
    clearTimeout(timer);
    const running = child;
    child = null;
    running?.kill();
    pending?.(null);
  }
  function prepare() {
    clearTimeout(timer);
    if (!child) {
      const running = (child = openHelper(spawn));
      const failed = () => {
        if (running === child) stop();
      };
      running.on("error", failed).on("exit", failed);
      running.stdin.on("error", failed);
      require("node:readline")
        .createInterface({ input: running.stdout })
        .on("line", (line) => {
          if (running !== child) return;
          try {
            pending?.(JSON.parse(line));
          } catch {
            failed();
          }
        });
    }
    timer = setTimeout(stop, 30000);
    timer.unref();
  }
  function query(request, signal, limit = 3500) {
    if (signal?.aborted || pending) return Promise.resolve(null);
    prepare();
    return new Promise((resolve) => {
      const timeout = setTimeout(stop, limit);
      signal?.addEventListener("abort", stop, { once: true });
      pending = (value) => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", stop);
        pending = null;
        resolve(value);
      };
      child.stdin.write(JSON.stringify(request) + "\n");
    });
  }
  function read(probe, header = false) {
    return query({ self: process.pid, tabs: true, probe, header });
  }
  return { prepare, read, query, stop };
}
// Reuse only the read-only process within a command. A new ActiveWindow
// and hit test are required for every lookup. Invokes stay one-shot.
function controlReader() {
  const reader = tabReader();
  return { ...createAdapter(spawn, reader), close: reader.stop };
}
module.exports = {
  createAdapter,
  tabReader,
  controlReader,
  ...createAdapter(),
};
