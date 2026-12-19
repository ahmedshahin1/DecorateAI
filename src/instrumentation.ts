/** Server start-up hook (Next.js): from a source checkout, start the local AI engine if it is installed. */
export async function register() {
  // This exact form lets Next.js drop the import from the edge bundle (the engine manager needs node:child_process).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { bootManagedEngine } = await import("./server/system/engine-manager");
    void bootManagedEngine();
  }
}
