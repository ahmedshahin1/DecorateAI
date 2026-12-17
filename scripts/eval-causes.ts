/** One reason → one cause group (the groups of the quality brief). */
export function causeOf(reason: string): string {
  const r = reason.toLowerCase();
  if (/no validated product photo|no photos|not a placeable/.test(r)) return "no usable photo (detection / segmentation / photo quality)";
  if (/several|multiple|other product|neighbour|set of/.test(r)) return "multiple objects in the photo";
  if (/cut-out is missing|cut-out has a gap|gap \(/.test(r)) return "incomplete segmentation";
  if (/hidden in this photo|occlu/.test(r)) return "occluded product";
  if (/open shell|not reconstructed/.test(r)) return "missing surfaces";
  if (/wall piece .* deep|orientation|upside|tilt/.test(r)) return "orientation / mounting";
  if (/colour differs|texture/.test(r)) return "material / texture";
  if (/(width|height|depth) [\d.]+ cm vs catalog/.test(r)) return "dimensions off the catalog";
  if (/silhouette matches|implausible/.test(r)) return "shape does not match the photo";
  if (/proportions disagree|taller than the catalog height/.test(r)) return "photo proportions disagree with the catalog size";
  if (/engine http|timeout|econn|failed to|error/.test(r)) return "engine error";
  return "other";
}
