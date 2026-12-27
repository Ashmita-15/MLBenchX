/**
 * Loads the code editor, with the charting library first.
 *
 * Monaco installs a global AMD `define`. A UMD module that is evaluated afterwards sees
 * it, registers itself there and exports nothing, and recharts bundles one (decimal.js).
 * Opening the editor before the first chart would then break every chart in the tab, so
 * the charts are evaluated before Monaco can load.
 */
export const loadEditor = async () => {
  await import("../components/charts");
  return import("./CodeSurface");
};
