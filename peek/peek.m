// peek: keep a window, a video or the camera in a small panel above everything, so it can stay in
// view while something else has the screen; made for agents, which drive a browser behind other
// windows.
//
//   peek list                     windows and cameras that can be shown, and the panels open now (JSON)
//   peek window <query>           mirror a window: its id, or part of its app name or title
//   peek video <file|url>         play a video
//   peek camera [name]            the camera in a circle: the first whose name holds NAME, else the built-in one
//   peek close [pid]              close one panel, or all of them
//
//   --at POSITION  top-left, top, top-right, bottom-left, bottom, bottom-right (default), or X,Y: the
//                  panel's top-left corner in points from the screen's top-left
//   --size N       the panel's width in points (default 480; a camera's diameter, default 220)
//
// window, video and camera print the panel as JSON and return at once; the panel runs in its own
// process. In a panel: drag to move, scroll or pinch to resize, right-click > Close. Clicking a
// mirrored window's panel brings that window's app forward; double-clicking the camera hides its
// ring. A window behind others still shows; a minimized one does not. Mirroring needs Screen
// Recording for the terminal, the camera needs Camera.
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <Cocoa/Cocoa.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <signal.h>
#include <spawn.h>

extern char **environ;

static NSString *registry(void) {
  NSString *dir = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Caches/peek"];
  [NSFileManager.defaultManager createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
  return dir;
}

static void print(id json) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:json options:NSJSONWritingSortedKeys | NSJSONWritingWithoutEscapingSlashes error:nil];
  printf("%s\n", [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String);
}

static int fail(NSString *message) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:@{@"error" : message} options:NSJSONWritingWithoutEscapingSlashes error:nil];
  fprintf(stderr, "%s\n", [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String);
  return 1;
}

// ScreenCaptureKit answers on another queue; the CLI waits for it
static SCShareableContent *content(NSError **error) {
  __block SCShareableContent *result;
  __block NSError *err;
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  [SCShareableContent getShareableContentExcludingDesktopWindows:YES
                                             onScreenWindowsOnly:NO
                                               completionHandler:^(SCShareableContent *c, NSError *e) {
                                                 result = c;
                                                 err = e;
                                                 dispatch_semaphore_signal(done);
                                               }];
  dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
  if (error) *error = err;
  return result;
}

static NSArray<SCWindow *> *shown(SCShareableContent *c) {
  NSIndexSet *ok = [c.windows indexesOfObjectsPassingTest:^BOOL(SCWindow *w, NSUInteger i, BOOL *stop) {
    return w.windowLayer == 0 && w.frame.size.width > 80 && w.frame.size.height > 80 &&
           w.owningApplication.processID != getpid();
  }];
  return [c.windows objectsAtIndexes:ok];
}

static NSDictionary *describe(SCWindow *w) {
  return @{
    @"id" : @(w.windowID),
    @"app" : w.owningApplication.applicationName ?: @"",
    @"title" : w.title ?: @"",
    @"onScreen" : @(w.onScreen),
    @"width" : @((int)w.frame.size.width),
    @"height" : @((int)w.frame.size.height),
  };
}

// An id matches exactly; otherwise, of the windows whose app name or title contains the query, one
// on screen before one that is not, then the largest
static SCWindow *find(NSArray<SCWindow *> *windows, NSString *query) {
  NSInteger n = query.integerValue;
  if (n > 0 && [NSString stringWithFormat:@"%ld", n].length == query.length) {
    for (SCWindow *w in windows)
      if (w.windowID == (CGWindowID)n) return w;
    return nil;
  }
  SCWindow *best;
  for (SCWindow *w in windows) {
    BOOL hit = [w.owningApplication.applicationName localizedCaseInsensitiveContainsString:query] ||
               [w.title localizedCaseInsensitiveContainsString:query];
    if (!hit) continue;
    BOOL better = !best || (w.onScreen && !best.onScreen) ||
                  (w.onScreen == best.onScreen &&
                   w.frame.size.width * w.frame.size.height > best.frame.size.width * best.frame.size.height);
    if (better) best = w;
  }
  return best;
}

static NSArray *openPanels(void) {
  NSMutableArray *panels = [NSMutableArray array];
  for (NSString *name in [NSFileManager.defaultManager contentsOfDirectoryAtPath:registry() error:nil]) {
    NSString *file = [registry() stringByAppendingPathComponent:name];
    pid_t pid = name.intValue;
    NSDictionary *panel = [NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:file] options:0 error:nil];
    if (pid > 0 && kill(pid, 0) == 0 && panel) [panels addObject:panel];
    else [NSFileManager.defaultManager removeItemAtPath:file error:nil];  // its panel is gone
  }
  return panels;
}

static NSArray<AVCaptureDevice *> *cameras(void) {
  return [AVCaptureDeviceDiscoverySession
             discoverySessionWithDeviceTypes:@[ AVCaptureDeviceTypeBuiltInWideAngleCamera, AVCaptureDeviceTypeExternal, AVCaptureDeviceTypeContinuityCamera ]
                                   mediaType:AVMediaTypeVideo
                                    position:AVCaptureDevicePositionUnspecified]
      .devices;
}

static NSArray<NSString *> *positions(void) {
  return @[ @"top-left", @"top", @"top-right", @"bottom-left", @"bottom", @"bottom-right" ];
}

// X,Y counts from the screen's top-left; AppKit counts y up from the bottom
static NSRect place(NSString *at, CGFloat width, CGFloat height) {
  NSScreen *screen = NSScreen.mainScreen ?: NSScreen.screens.firstObject;
  NSArray<NSString *> *xy = [at componentsSeparatedByString:@","];
  if (xy.count == 2)
    return NSMakeRect(NSMinX(screen.frame) + xy[0].doubleValue, NSMaxY(screen.frame) - xy[1].doubleValue - height, width, height);
  NSRect area = screen.visibleFrame;
  CGFloat margin = 16;
  CGFloat x = [at hasSuffix:@"left"]                                         ? NSMinX(area) + margin
              : ([at isEqualToString:@"top"] || [at isEqualToString:@"bottom"]) ? NSMidX(area) - width / 2
                                                                              : NSMaxX(area) - margin - width;
  CGFloat y = [at hasPrefix:@"top"] ? NSMaxY(area) - margin - height : NSMinY(area) + margin;
  return NSMakeRect(x, y, width, height);
}

static BOOL number(NSString *s, double *out) {
  NSScanner *scan = [NSScanner scannerWithString:[s stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet]];
  return [scan scanDouble:out] && scan.atEnd;
}

// --- the panel process ---

@interface Panel : NSPanel
@end
@implementation Panel
- (BOOL)canBecomeKeyWindow { return YES; }
@end

@interface Host : NSObject <NSApplicationDelegate, NSWindowDelegate>
@property Panel *panel;
@property NSString *file;
@property AVCaptureSession *session;
- (void)grow:(CGFloat)delta;
@end

static NSMenu *closeMenu(void) {
  NSMenu *menu = [NSMenu new];
  [menu addItemWithTitle:@"Close" action:@selector(terminate:) keyEquivalent:@""];
  return menu;
}

@interface Mirror : NSView <SCStreamOutput, SCStreamDelegate>
@property pid_t app;
@property SCStream *stream;
@property BOOL dragged;
@property(weak) Host *host;
@end

@implementation Mirror
- (BOOL)wantsUpdateLayer { return YES; }
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (void)mouseDown:(NSEvent *)event {
  self.dragged = NO;
}
- (void)mouseDragged:(NSEvent *)event {
  if (!self.dragged) [self.window performWindowDragWithEvent:event];
  self.dragged = YES;
}
- (void)mouseUp:(NSEvent *)event {
  if (!self.dragged)
    [[NSRunningApplication runningApplicationWithProcessIdentifier:self.app] activateWithOptions:0];
}
- (void)scrollWheel:(NSEvent *)event { [self.host grow:event.scrollingDeltaY]; }
- (void)magnifyWithEvent:(NSEvent *)event { [self.host grow:event.magnification * 200]; }
- (NSMenu *)menuForEvent:(NSEvent *)event { return closeMenu(); }
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)buffer ofType:(SCStreamOutputType)type {
  CVImageBufferRef image = CMSampleBufferGetImageBuffer(buffer);
  if (!image) return;  // an idle frame: nothing changed
  IOSurfaceRef surface = CVPixelBufferGetIOSurface(image);
  if (!surface) return;
  id contents = (__bridge id)surface;
  dispatch_async(dispatch_get_main_queue(), ^{
    self.layer.contents = contents;
  });
}
// The window closed, or capture was refused
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  dispatch_async(dispatch_get_main_queue(), ^{
    [NSApp terminate:nil];
  });
}
@end

@interface Bubble : NSView
@property AVCaptureVideoPreviewLayer *preview;
@property CALayer *ring;
@property(weak) Host *host;
@end

@implementation Bubble
- (instancetype)initWithSession:(AVCaptureSession *)session {
  self = [super initWithFrame:NSZeroRect];
  CALayer *root = [CALayer layer];
  // The preview layer clips itself: its video escapes a parent's corner mask, which left a square
  // image behind a round ring
  self.preview = [AVCaptureVideoPreviewLayer layerWithSession:session];
  self.preview.videoGravity = AVLayerVideoGravityResizeAspectFill;
  self.preview.masksToBounds = YES;
  self.preview.backgroundColor = NSColor.blackColor.CGColor;
  self.ring = [CALayer layer];
  self.ring.borderColor = NSColor.whiteColor.CGColor;
  self.ring.borderWidth = 3;
  [root addSublayer:self.preview];
  [root addSublayer:self.ring];
  self.layer = root;
  self.wantsLayer = YES;
  return self;
}
- (void)layout {
  [super layout];
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  for (CALayer *l in @[ self.preview, self.ring ]) {
    l.frame = self.bounds;
    l.cornerRadius = self.bounds.size.width / 2;
  }
  [CATransaction commit];
  [self.window invalidateShadow];
}
- (BOOL)acceptsFirstResponder { return YES; }
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (void)mouseDown:(NSEvent *)event {
  if (event.clickCount == 2) self.ring.borderWidth = self.ring.borderWidth > 0 ? 0 : 3;
  else [self.window performWindowDragWithEvent:event];
}
- (void)scrollWheel:(NSEvent *)event { [self.host grow:event.scrollingDeltaY]; }
- (void)magnifyWithEvent:(NSEvent *)event { [self.host grow:event.magnification * 200]; }
- (void)keyDown:(NSEvent *)event {
  if (event.keyCode == 53) [NSApp terminate:nil];  // Esc
  else [super keyDown:event];
}
- (NSMenu *)menuForEvent:(NSEvent *)event { return closeMenu(); }
@end

@implementation Host
- (void)start:(NSString *)at {
  NSApplication.sharedApplication.activationPolicy = NSApplicationActivationPolicyAccessory;
  self.file = [registry() stringByAppendingPathComponent:[NSString stringWithFormat:@"%d", getpid()]];
  NSApp.delegate = self;
}
// A titled panel the size of what it shows, which keeps its shape as it resizes
- (void)show:(NSView *)view aspect:(NSSize)aspect width:(CGFloat)width at:(NSString *)at title:(NSString *)title {
  self.panel = [[Panel alloc]
      initWithContentRect:place(at, width, width * aspect.height / aspect.width)
                styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable |
                          NSWindowStyleMaskFullSizeContentView | NSWindowStyleMaskNonactivatingPanel |
                          NSWindowStyleMaskUtilityWindow
                  backing:NSBackingStoreBuffered
                    defer:NO];
  self.panel.title = title;
  self.panel.titleVisibility = NSWindowTitleHidden;
  self.panel.titlebarAppearsTransparent = YES;
  self.panel.level = NSFloatingWindowLevel;
  self.panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
  self.panel.contentAspectRatio = aspect;
  [self present:view];
}
// A borderless circle, above full-screen apps and out of the window cycle
- (void)showRound:(NSView *)view diameter:(CGFloat)size at:(NSString *)at {
  self.panel = [[Panel alloc] initWithContentRect:place(at, size, size)
                                        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                          backing:NSBackingStoreBuffered
                                            defer:NO];
  self.panel.opaque = NO;
  self.panel.backgroundColor = NSColor.clearColor;
  self.panel.hasShadow = YES;
  self.panel.level = NSStatusWindowLevel;
  self.panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary |
                                  NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorIgnoresCycle;
  self.panel.movableByWindowBackground = YES;
  [self present:view];
}
- (void)present:(NSView *)view {
  self.panel.hidesOnDeactivate = NO;
  self.panel.delegate = self;
  self.panel.contentView = view;
  [self.panel orderFrontRegardless];
}
// Scroll or pinch: larger or smaller about the centre, in the same shape
- (void)grow:(CGFloat)delta {
  NSRect old = self.panel.frame;
  CGFloat width = MIN(MAX(old.size.width + delta, 80), 1600);
  if (width == old.size.width) return;
  CGFloat height = width * old.size.height / old.size.width;
  [self.panel setFrame:NSMakeRect(NSMidX(old) - width / 2, NSMidY(old) - height / 2, width, height) display:YES];
}
- (void)windowWillClose:(NSNotification *)note { [NSApp terminate:nil]; }
- (void)applicationWillTerminate:(NSNotification *)note {
  [self.session stopRunning];
  [NSFileManager.defaultManager removeItemAtPath:self.file error:nil];
}
@end

static int serveWindow(CGWindowID wid, NSString *at, CGFloat width) {
  SCWindow *window;
  for (SCWindow *w in content(nil).windows)
    if (w.windowID == wid) window = w;
  if (!window) return 1;
  Host *host = [Host new];
  Mirror *mirror = [Mirror new];
  mirror.wantsLayer = YES;
  mirror.layer.contentsGravity = kCAGravityResizeAspect;
  mirror.app = window.owningApplication.processID;
  mirror.host = host;

  CGFloat scale = NSScreen.mainScreen.backingScaleFactor;
  SCStreamConfiguration *config = [SCStreamConfiguration new];
  config.width = (size_t)(window.frame.size.width * scale);
  config.height = (size_t)(window.frame.size.height * scale);
  config.minimumFrameInterval = CMTimeMake(1, 30);
  config.showsCursor = NO;
  config.queueDepth = 3;
  SCContentFilter *filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:window];
  mirror.stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:mirror];
  [mirror.stream addStreamOutput:mirror type:SCStreamOutputTypeScreen sampleHandlerQueue:dispatch_get_main_queue() error:nil];
  [mirror.stream startCaptureWithCompletionHandler:^(NSError *e) {
    if (e) dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
  }];

  [host start:at];
  [host show:mirror aspect:window.frame.size width:width ?: MIN(480, window.frame.size.width) at:at title:window.title ?: @""];
  [NSApp run];
  return 0;
}

static int serveVideo(NSURL *url, NSString *at, CGFloat width) {
  Host *host = [Host new];
  AVPlayerView *view = [AVPlayerView new];
  view.player = [AVPlayer playerWithURL:url];
  view.controlsStyle = AVPlayerViewControlsStyleFloating;
  view.allowsPictureInPicturePlayback = YES;
  [view.player play];
  [host start:at];
  [host show:view aspect:NSMakeSize(16, 9) width:width ?: 480 at:at title:url.lastPathComponent];  // the player letterboxes
  [NSApp run];
  return 0;
}

static int serveCamera(NSString *uid, NSString *at, CGFloat size) {
  AVCaptureDevice *device = [AVCaptureDevice deviceWithUniqueID:uid];
  AVCaptureDeviceInput *input = device ? [AVCaptureDeviceInput deviceInputWithDevice:device error:nil] : nil;
  if (!input) return 1;
  Host *host = [Host new];
  host.session = [AVCaptureSession new];
  [host.session beginConfiguration];
  host.session.sessionPreset = AVCaptureSessionPresetHigh;
  if ([host.session canAddInput:input]) [host.session addInput:input];
  [host.session commitConfiguration];
  Bubble *bubble = [[Bubble alloc] initWithSession:host.session];
  bubble.host = host;
  AVCaptureConnection *connection = bubble.preview.connection;
  if (connection.isVideoMirroringSupported) {  // as in a mirror
    connection.automaticallyAdjustsVideoMirroring = NO;
    connection.videoMirrored = YES;
  }
  [host start:at];
  [host showRound:bubble diameter:size ?: 220 at:at];
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    [host.session startRunning];
  });
  [NSApp run];
  return 0;
}

// --- the CLI ---

// The panel outlives this command: a new session, no terminal, its own process
static pid_t spawn(NSArray<NSString *> *args, NSDictionary *panel) {
  posix_spawnattr_t attr;
  posix_spawnattr_init(&attr);
  posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSID);
  posix_spawn_file_actions_t files;
  posix_spawn_file_actions_init(&files);
  for (int fd = 0; fd < 3; fd++) posix_spawn_file_actions_addopen(&files, fd, "/dev/null", O_RDWR, 0);
  NSString *self = NSProcessInfo.processInfo.arguments[0];
  NSMutableArray *all = [NSMutableArray arrayWithObject:self];
  [all addObjectsFromArray:args];
  char *argv[all.count + 1];
  for (NSUInteger i = 0; i < all.count; i++) argv[i] = (char *)[all[i] UTF8String];
  argv[all.count] = NULL;
  pid_t pid = 0;
  if (posix_spawn(&pid, NSBundle.mainBundle.executablePath.UTF8String, &files, &attr, argv, environ) != 0) return 0;
  NSMutableDictionary *entry = [panel mutableCopy];
  entry[@"pid"] = @(pid);
  NSData *data = [NSJSONSerialization dataWithJSONObject:entry options:NSJSONWritingSortedKeys | NSJSONWritingWithoutEscapingSlashes error:nil];
  [data writeToFile:[registry() stringByAppendingPathComponent:[NSString stringWithFormat:@"%d", pid]] atomically:YES];
  print(entry);
  return pid;
}

static NSDictionary *describeCamera(AVCaptureDevice *d) {
  return @{@"id" : d.uniqueID, @"name" : d.localizedName};
}

// Asked here, in the terminal's process, so a refusal is reported; the panel has no terminal
static NSString *cameraAccess(void) {
  AVAuthorizationStatus status = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo];
  if (status == AVAuthorizationStatusNotDetermined) {
    __block BOOL granted = NO;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeVideo
                             completionHandler:^(BOOL ok) {
                               granted = ok;
                               dispatch_semaphore_signal(done);
                             }];
    dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
    status = granted ? AVAuthorizationStatusAuthorized : AVAuthorizationStatusDenied;
  }
  return status == AVAuthorizationStatusAuthorized
             ? nil
             : @"no camera access; allow the terminal app in System Settings > Privacy & Security > Camera";
}

static NSString *usage = @"usage: peek list | window <id|app|title> | video <file|url> | camera [name] | close [pid]\n"
                         @"       window, video and camera take --at top-left|top|top-right|bottom-left|bottom|bottom-right|X,Y and --size N";

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    NSArray<NSString *> *all = [NSProcessInfo.processInfo.arguments subarrayWithRange:NSMakeRange(1, argc - 1)];
    NSString *verb = all.firstObject ?: @"";

    if ([verb isEqualToString:@"--serve-window"]) return serveWindow((CGWindowID)[all[1] intValue], all[2], all[3].doubleValue);
    if ([verb isEqualToString:@"--serve-video"]) return serveVideo([NSURL URLWithString:all[1]], all[2], all[3].doubleValue);
    if ([verb isEqualToString:@"--serve-camera"]) return serveCamera(all[1], all[2], all[3].doubleValue);

    // --at and --size, for every panel; what is left is the verb and its operands
    NSString *at = @"bottom-right";
    double size = 0;
    NSMutableArray<NSString *> *args = [NSMutableArray array];
    for (NSUInteger i = 0; i < all.count; i++) {
      NSString *a = all[i];
      BOOL flag = [a isEqualToString:@"--at"] || [a isEqualToString:@"--size"];
      if (!flag) {
        [args addObject:a];
        continue;
      }
      if (i + 1 == all.count) return fail([NSString stringWithFormat:@"%@ needs a value", a]);
      NSString *v = all[++i];
      if ([a isEqualToString:@"--size"]) {
        if (!number(v, &size) || size < 80) return fail([NSString stringWithFormat:@"--size takes a number of points, 80 or more, not '%@'", v]);
        continue;
      }
      NSArray<NSString *> *xy = [v componentsSeparatedByString:@","];
      double x, y;
      if (![positions() containsObject:v] && !(xy.count == 2 && number(xy[0], &x) && number(xy[1], &y)))
        return fail([NSString stringWithFormat:@"--at takes %@ or X,Y like 900,120, not '%@'", [positions() componentsJoinedByString:@", "], v]);
      at = v;
    }
    NSString *placed = [NSString stringWithFormat:@"%g", size];

    if ([verb isEqualToString:@"list"]) {
      NSMutableArray *cams = [NSMutableArray array];
      for (AVCaptureDevice *d in cameras()) [cams addObject:describeCamera(d)];
      NSMutableDictionary *out = [@{@"cameras" : cams, @"open" : openPanels()} mutableCopy];
      NSError *error;
      SCShareableContent *c = content(&error);
      if (c) {
        NSMutableArray *windows = [NSMutableArray array];
        for (SCWindow *w in shown(c)) [windows addObject:describe(w)];
        out[@"windows"] = windows;
      } else {
        out[@"windowsError"] = [NSString stringWithFormat:@"cannot list windows (%@); give the terminal app Screen Recording in System Settings > Privacy & Security", error.localizedDescription];
      }
      print(out);
      return 0;
    }
    if ([verb isEqualToString:@"window"] && args.count == 2) {
      NSError *error;
      SCShareableContent *c = content(&error);
      if (!c) return fail([NSString stringWithFormat:@"cannot see windows (%@); give the terminal app Screen Recording in System Settings > Privacy & Security", error.localizedDescription]);
      SCWindow *w = find(shown(c), args[1]);
      if (!w) return fail([NSString stringWithFormat:@"no window matches '%@'; peek list shows them", args[1]]);
      if (!w.onScreen) return fail([NSString stringWithFormat:@"window %u is minimized or on another Space; it must be on screen, behind others is fine", w.windowID]);
      NSMutableDictionary *panel = [describe(w) mutableCopy];
      panel[@"kind"] = @"window";
      return spawn(@[ @"--serve-window", [NSString stringWithFormat:@"%u", w.windowID], at, placed ], panel) ? 0 : fail(@"could not start the panel");
    }
    if ([verb isEqualToString:@"video"] && args.count == 2) {
      NSString *arg = args[1];
      NSURL *url = [arg containsString:@"://"] ? [NSURL URLWithString:arg]
                                              : [NSURL fileURLWithPath:arg.stringByStandardizingPath];
      if (!url) return fail([NSString stringWithFormat:@"'%@' is not a file or URL", arg]);
      if (url.isFileURL && ![NSFileManager.defaultManager fileExistsAtPath:url.path])
        return fail([NSString stringWithFormat:@"no such file: %@", url.path]);
      return spawn(@[ @"--serve-video", url.absoluteString, at, placed ], @{@"kind" : @"video", @"url" : url.absoluteString})
                 ? 0
                 : fail(@"could not start the panel");
    }
    if ([verb isEqualToString:@"camera"] && args.count <= 2) {
      NSArray<AVCaptureDevice *> *all = cameras();
      AVCaptureDevice *device;
      if (args.count == 2) {
        for (AVCaptureDevice *d in all)
          if (!device && [d.localizedName localizedCaseInsensitiveContainsString:args[1]]) device = d;
        if (!device) return fail([NSString stringWithFormat:@"no camera matches '%@'; peek list shows them", args[1]]);
      } else {
        for (AVCaptureDevice *d in all)
          if (!device && [d.deviceType isEqualToString:AVCaptureDeviceTypeBuiltInWideAngleCamera]) device = d;
        device = device ?: all.firstObject;
        if (!device) return fail(@"no camera found");
      }
      NSString *denied = cameraAccess();
      if (denied) return fail(denied);
      NSMutableDictionary *panel = [describeCamera(device) mutableCopy];
      panel[@"kind"] = @"camera";
      return spawn(@[ @"--serve-camera", device.uniqueID, at, placed ], panel) ? 0 : fail(@"could not start the panel");
    }
    if ([verb isEqualToString:@"close"] && args.count <= 2) {
      NSMutableArray *closed = [NSMutableArray array];
      for (NSDictionary *panel in openPanels()) {
        pid_t pid = [panel[@"pid"] intValue];
        if (args.count == 2 && pid != [args[1] intValue]) continue;
        kill(pid, SIGTERM);  // too quick for the panel to remove its own entry
        [NSFileManager.defaultManager removeItemAtPath:[registry() stringByAppendingPathComponent:[NSString stringWithFormat:@"%d", pid]] error:nil];
        [closed addObject:@(pid)];
      }
      if (args.count == 2 && closed.count == 0) return fail([NSString stringWithFormat:@"no open panel %@", args[1]]);
      print(@{@"closed" : closed});
      return 0;
    }
    fprintf(stderr, "%s\n", usage.UTF8String);
    return 2;
  }
}
