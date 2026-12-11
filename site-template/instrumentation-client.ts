// The preview's element inspector (appx/inspector.ts), for AppxPrompt's editor. It loads in next dev only: a build
// drops the branch, so a built site ships none of it.

let inspector: typeof import("./appx/inspector") | undefined;

if (process.env.NODE_ENV === "development")
  void import("./appx/inspector").then((loaded) => {
    loaded.startInspector();
    inspector = loaded;
  });

export function onRouterTransitionStart(url: string) {
  inspector?.reportLocation(url);
}
