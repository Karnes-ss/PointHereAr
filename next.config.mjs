const nextConfig = {
  async rewrites() {
    return [
      {source: '/phone.html', destination: '/phone'},
      {source: '/expert.html', destination: '/expert'},
    ]
  },
}

export default nextConfig
