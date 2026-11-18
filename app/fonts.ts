// Fonts shared by the public site and admin. Both include the Cyrillic
// subset, which covers ѓ, ќ, ѕ, љ, њ and џ.
import { Inter, Playfair_Display } from "next/font/google";

export const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin", "cyrillic"],
  display: "swap",
});

export const playfair = Playfair_Display({
  variable: "--font-playfair",
  subsets: ["latin", "cyrillic"],
  display: "swap",
});
