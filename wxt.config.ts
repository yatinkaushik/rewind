import { defineConfig, type WxtViteConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

function pruneDuplicateOrtWasmPlugin() {
  return {
    name: 'prune-duplicate-ort-wasm',
    generateBundle(_options: unknown, bundle: Record<string, { fileName?: string }>) {
      for (const key of Object.keys(bundle)) {
        if (key.startsWith('assets/ort-wasm') && key.endsWith('.wasm')) {
          delete bundle[key];
        }
      }
    },
  };
}

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  vite: () =>
    ({
      plugins: [tailwindcss(), pruneDuplicateOrtWasmPlugin()],
      build: {
        target: 'esnext',
        sourcemap: false,
      },
    }) as WxtViteConfig,
  manifest: {
    name: 'Rewind — Local AI Browser Memory',
    short_name: 'Rewind',
    description:
      'Never lose anything you find online. Privacy-first, local-first AI search and conversational memory for your browsing.',
    version: '0.5.0',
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
    omnibox: {
      keyword: 'rw',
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
  },
});
