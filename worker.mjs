import { handleAsNodeRequest } from 'cloudflare:node';
import { server } from './server.mjs';

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      process.env.DEEPSEEK_API_KEY = env.DEEPSEEK_API_KEY || '';
      process.env.DEEPSEEK_BASE_URL = env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
      process.env.DEEPSEEK_MODEL = env.DEEPSEEK_MODEL || 'deepseek-chat';
      return handleAsNodeRequest(Number(process.env.PORT || 3000), request);
    }
    return env.ASSETS.fetch(request);
  },
};
