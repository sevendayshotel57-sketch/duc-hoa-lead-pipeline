import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  productionBrowserSourceMaps: false,
  serverExternalPackages: ['puppeteer-core', 'xlsx', 'exceljs'],
  outputFileTracingRoot: path.join(__dirname),
};

export default nextConfig;
