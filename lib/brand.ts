/**
 * Product brand strings — single source of truth.
 *
 * Change the values here to rebrand every user-facing surface (browser tab
 * title, sidebar/header wordmark, welcome toast, etc.) in one place.
 */
export const BRAND_NAME = "Hilliard Collectibles";
/** Compact form for tight spaces (narrow sidebar, mobile header). */
export const BRAND_SHORT = "Hilliard";
/** Two-letter monogram for the logo badge. */
export const BRAND_MONOGRAM = "HC";
export const BRAND_TAGLINE = "Card business back office";

/** Logo assets (transparent PNGs in public/brand). White = for dark surfaces. */
export const BRAND_LOGO = {
  horizontalWhite: "/brand/logo-horizontal-white.png",
  horizontalBlack: "/brand/logo-horizontal-black.png",
  stackedWhite: "/brand/logo-stacked-white.png",
  stackedBlack: "/brand/logo-stacked-black.png",
  monogramWhite: "/brand/monogram-white.png",
  monogramBlack: "/brand/monogram-black.png",
  /** Intrinsic aspect ratio (w / h) of the horizontal lockup. */
  horizontalAspect: 1200 / 259,
} as const;
