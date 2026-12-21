/**
 * PostCSS 配置。
 * Tailwind 4 通过 @tailwindcss/postcss 插件接入，样式入口在 src/app/globals.css。
 */
const config = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};

export default config;
