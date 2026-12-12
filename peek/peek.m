// peek: keep a window or a video in a small panel above everything, so it can stay in view while
// something else has the screen; made for agents, which drive a browser behind other windows.
//
//   peek list              windows that can be shown, and the panels open now (JSON)
//   peek window <query>    mirror a window: its id, or part of its app name or title
//   peek video <file|url>  play a video
//   peek close [pid]       close one panel, or all of them
//
// window and video print the panel as JSON and return at once; the panel runs in its own process.
// Clicking a mirrored window's panel brings that window's app forward. A window behind others
// still shows; a minimized one does not. Mirroring needs Screen Recording for the terminal.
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

// --- the panel process ---

@interface Panel : NSPanel
@end
@implementation Panel
- (BOOL)canBecomeKeyWindow { return YES; }
@end

@interface Mirror : NSView <SCStreamOutput, SCStreamDelegate>
@property pid_t app;
@property SCStream *stream;
@property BOOL dragged;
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

@interface Host : NSObject <NSApplicationDelegate, NSWindowDelegate>
@property Panel *panel;
@property NSString *file;
@end

@implementation Host
- (void)show:(NSView *)view size:(NSSize)size title:(NSString *)title {
  NSRect screen = NSScreen.mainScreen.visibleFrame;
  CGFloat width = MIN(480, size.width), height = width * size.height / size.width;
  NSRect frame = NSMakeRect(NSMaxX(screen) - width - 16, NSMinY(screen) + 16, width, height);
  self.panel = [[Panel alloc]
      initWithContentRect:frame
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
  self.panel.hidesOnDeactivate = NO;
  self.panel.contentAspectRatio = size;
  self.panel.delegate = self;
  self.panel.contentView = view;
  [self.panel orderFrontRegardless];
}
- (void)windowWillClose:(NSNotification *)note { [NSApp terminate:nil]; }
- (void)applicationWillTerminate:(NSNotification *)note {
  [NSFileManager.defaultManager removeItemAtPath:self.file error:nil];
}
@end

static int serveWindow(CGWindowID wid) {
  SCWindow *window;
  for (SCWindow *w in content(nil).windows)
    if (w.windowID == wid) window = w;
  if (!window) return 1;
  Host *host = [Host new];
  Mirror *mirror = [Mirror new];
  mirror.wantsLayer = YES;
  mirror.layer.contentsGravity = kCAGravityResizeAspect;
  mirror.app = window.owningApplication.processID;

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

  NSApplication.sharedApplication.activationPolicy = NSApplicationActivationPolicyAccessory;
  host.file = [registry() stringByAppendingPathComponent:[NSString stringWithFormat:@"%d", getpid()]];
  NSApp.delegate = host;
  [host show:mirror size:window.frame.size title:window.title ?: @""];
  [NSApp run];
  return 0;
}

static int serveVideo(NSURL *url) {
  Host *host = [Host new];
  AVPlayerView *view = [AVPlayerView new];
  view.player = [AVPlayer playerWithURL:url];
  view.controlsStyle = AVPlayerViewControlsStyleFloating;
  view.allowsPictureInPicturePlayback = YES;
  [view.player play];
  NSApplication.sharedApplication.activationPolicy = NSApplicationActivationPolicyAccessory;
  host.file = [registry() stringByAppendingPathComponent:[NSString stringWithFormat:@"%d", getpid()]];
  NSApp.delegate = host;
  [host show:view size:NSMakeSize(1280, 720) title:url.lastPathComponent];  // 16:9; the player letterboxes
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

static NSString *usage = @"usage: peek list | window <id|app|title> | video <file|url> | close [pid]";

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    NSArray<NSString *> *args = [NSProcessInfo.processInfo.arguments subarrayWithRange:NSMakeRange(1, argc - 1)];
    NSString *verb = args.firstObject ?: @"";

    if ([verb isEqualToString:@"--serve-window"]) return serveWindow((CGWindowID)[args[1] intValue]);
    if ([verb isEqualToString:@"--serve-video"]) return serveVideo([NSURL URLWithString:args[1]]);

    if ([verb isEqualToString:@"list"]) {
      NSError *error;
      SCShareableContent *c = content(&error);
      if (!c) return fail([NSString stringWithFormat:@"cannot list windows (%@); give the terminal app Screen Recording in System Settings > Privacy & Security", error.localizedDescription]);
      NSMutableArray *windows = [NSMutableArray array];
      for (SCWindow *w in shown(c)) [windows addObject:describe(w)];
      print(@{@"windows" : windows, @"open" : openPanels()});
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
      return spawn(@[ @"--serve-window", [NSString stringWithFormat:@"%u", w.windowID] ], panel) ? 0 : fail(@"could not start the panel");
    }
    if ([verb isEqualToString:@"video"] && args.count == 2) {
      NSString *arg = args[1];
      NSURL *url = [arg containsString:@"://"] ? [NSURL URLWithString:arg]
                                              : [NSURL fileURLWithPath:arg.stringByStandardizingPath];
      if (!url) return fail([NSString stringWithFormat:@"'%@' is not a file or URL", arg]);
      if (url.isFileURL && ![NSFileManager.defaultManager fileExistsAtPath:url.path])
        return fail([NSString stringWithFormat:@"no such file: %@", url.path]);
      return spawn(@[ @"--serve-video", url.absoluteString ], @{@"kind" : @"video", @"url" : url.absoluteString})
                 ? 0
                 : fail(@"could not start the panel");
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
