/**
 * Merchant images that are measurement drawings, not photos of the product (by file name). "logo" is NOT a sign:
 * the merchant's product photos are Canva exports named "…-Clothing-Logo-16.png"; a real logo is rejected later
 * because no product is detected in it.
 */
export const isChartPhoto = (url: string) => /dimen|size-?chart|measure/i.test(url.split("/").pop() ?? "");
