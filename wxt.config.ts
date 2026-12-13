import { defineConfig, type WxtViteConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  vite: () =>
    ({
      plugins: [tailwindcss()],
      build: {
        target: 'esnext',
      },
    }) as WxtViteConfig,
  manifest: {
    name: 'Rewind — Local AI Browser Memory',
    short_name: 'Rewind',
    description:
      'Never lose anything you find online. Privacy-first, local-first AI search and conversational memory for your browsing.',
    version: '0.1.0',
    permissions: ['storage', 'unlimitedStorage', 'sidePanel', 'offscreen', 'tabs', 'alarms'],
    optional_permissions: ['history'],
    host_permissions: ['http://*/*', 'https://*/*'],
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    action: {
      default_title: 'Open Rewind Memory',
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
      },
    },
    side_panel: {
      default_path: 'sidepanel.html',
    },
    commands: {
      _execute_action: {
        suggested_key: {
          default: 'Alt+Shift+R',
        },
        description: 'Open Rewind side panel',
      },
    },
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    web_accessible_resources: [
      {
        resources: ['onnx/*'],
        matches: ['<all_urls>'],
      },
    ],
  },
});
