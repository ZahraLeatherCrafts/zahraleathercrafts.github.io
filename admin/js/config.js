/**
 * Zahra Leather Crafts — Cloudflare Backend Config
 */

const CF_API_URL = window.ZAHRA_CF_API_URL || 'https://zahra-api.zahraleathercrafts.workers.dev';
const CF_R2_PUBLIC_URL = window.ZAHRA_CF_R2_URL || 'https://pub-059977dcc8a34c23a0bf181f25c5cfa0.r2.dev';

const supabaseClient = window.createZahraCloudflareClient(CF_API_URL, CF_R2_PUBLIC_URL);

// Storage folder/bucket name inside R2
const STORAGE_BUCKET = 'product-images';
