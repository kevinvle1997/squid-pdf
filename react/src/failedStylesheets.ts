// Vite asks for a chunk's stylesheet only once, so one that failed would leave the chunk's next try unstyled.
const failed = new Set<HTMLLinkElement>();

// A load's failure doesn't bubble, so it's heard on its way down.
document.addEventListener(
  "error",
  ({ target }) => {
    if (target instanceof HTMLLinkElement && target.rel === "stylesheet") failed.add(target);
  },
  true,
);

function askedAgain(stylesheet: HTMLLinkElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const again = stylesheet.cloneNode() as HTMLLinkElement;
    again.addEventListener("load", () => resolve());
    again.addEventListener("error", () => reject(new Error(`Couldn't load ${again.href}`)));
    stylesheet.replaceWith(again);
  });
}

export async function askAgainForFailedStylesheets(): Promise<void> {
  const stylesheets = [...failed];
  failed.clear();
  await Promise.all(stylesheets.map(askedAgain));
}
