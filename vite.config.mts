import { defineConfig, type Plugin } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';

function copyDirSync(src: string, dest: string) {
    if (!fs.existsSync(src)) return;
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const srcPath = path.join(src, entry.name);
        const destPath = path.join(dest, entry.name);
        if (entry.isDirectory()) {
            copyDirSync(srcPath, destPath);
        } else {
            fs.copyFileSync(srcPath, destPath);
        }
    }
}

function copyStaticAssetsPlugin(): Plugin {
    return {
        name: 'copy-static-assets',
        apply: 'build',
        closeBundle() {
            const root = process.cwd();
            const dist = path.join(root, 'dist');
            copyDirSync(path.join(root, 'assets'), path.join(dist, 'assets'));
            copyDirSync(path.join(root, 'data'), path.join(dist, 'data'));
            copyDirSync(path.join(root, 'vendor'), path.join(dist, 'vendor'));
            const swSrc = path.join(root, 'sw.js');
            if (fs.existsSync(swSrc)) {
                fs.copyFileSync(swSrc, path.join(dist, 'sw.js'));
            }
        }
    };
}

function productionCspPlugin(): Plugin {
    const csp = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: https:",
        "connect-src 'self' https: http://localhost:* http://127.0.0.1:*"
    ].join('; ');

    return {
        name: 'production-csp',
        apply: 'build',
        transformIndexHtml(html) {
            return html.replace(
                '<meta name="viewport"',
                `<meta http-equiv="Content-Security-Policy" content="${csp}">\n    <meta name="viewport"`
            );
        }
    };
}

export default defineConfig({
    plugins: [
        tailwindcss(),
        copyStaticAssetsPlugin(),
        productionCspPlugin()
    ],
    server: {
        port: 3000,
        host: '0.0.0.0',
        hmr: false
    },
    preview: {
        port: 3000,
        host: '0.0.0.0'
    },
    build: {
        outDir: 'dist',
        sourcemap: true
    }
});
