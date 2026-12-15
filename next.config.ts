import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['exceljs'],
  outputFileTracingRoot: path.join(__dirname),
};

export default nextConfig;
