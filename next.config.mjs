const nextConfig = {
  // The floating Next.js dev-tools button only appears in development and covers the page
  devIndicators: false,
  async rewrites() {
    return [
      {source: '/phone.html', destination: '/phone'},
      {source: '/expert.html', destination: '/expert'},
    ]
  },
}

export default nextConfig
