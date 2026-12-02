import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@fleetos/shared-types', '@fleetos/map-core'],
};

export default nextConfig;
