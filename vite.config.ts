import { defineConfig } from "vite";

// "./" makes every asset path relative, so the same build works at the root of a domain (Vercel)
// and in a sub-folder (GitHub Pages at /hoptrace/).
export default defineConfig({
  base: "./",
});
