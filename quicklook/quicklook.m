// quicklook FILE...: Finder's Quick Look panel from the terminal. Arrows step through the files; Esc or space closes it.
#import <Cocoa/Cocoa.h>
#import <Quartz/Quartz.h>

@interface Preview : NSObject <NSApplicationDelegate, QLPreviewPanelDataSource>
@property NSArray<NSURL *> *urls;
@end

@implementation Preview
- (void)applicationDidFinishLaunching:(NSNotification *)note {
  [NSApp activateIgnoringOtherApps:YES];
  [[QLPreviewPanel sharedPreviewPanel] makeKeyAndOrderFront:nil];
}
// The panel looks for its controller along the responder chain, which ends at the app delegate
- (BOOL)acceptsPreviewPanelControl:(QLPreviewPanel *)panel { return YES; }
- (void)beginPreviewPanelControl:(QLPreviewPanel *)panel { panel.dataSource = self; }
- (void)endPreviewPanelControl:(QLPreviewPanel *)panel { [NSApp terminate:nil]; }
- (NSInteger)numberOfPreviewItemsInPreviewPanel:(QLPreviewPanel *)panel { return self.urls.count; }
- (id<QLPreviewItem>)previewPanel:(QLPreviewPanel *)panel previewItemAtIndex:(NSInteger)i { return self.urls[i]; }
@end

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc < 2) {
      fprintf(stderr, "usage: quicklook FILE...\n");
      return 2;
    }
    NSMutableArray<NSURL *> *urls = [NSMutableArray array];
    for (int i = 1; i < argc; i++) {
      NSString *path = [NSString stringWithUTF8String:argv[i]];
      if (![NSFileManager.defaultManager fileExistsAtPath:path]) {
        fprintf(stderr, "quicklook: %s: no such file\n", argv[i]);
        return 1;
      }
      [urls addObject:[NSURL fileURLWithPath:path]];
    }
    Preview *preview = [Preview new];
    preview.urls = urls;
    NSApplication *app = NSApplication.sharedApplication;
    app.activationPolicy = NSApplicationActivationPolicyAccessory;
    app.delegate = preview;
    [app run];
  }
  return 0;
}
