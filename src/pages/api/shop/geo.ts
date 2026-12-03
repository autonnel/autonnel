import { defineRoute } from '@/lib/api/define-route';
import { requestCountry } from '@/lib/geo/request-country';
import type { ShopGeoDto } from '@/contracts/shop';

export const GET = defineRoute('GET /api/shop/geo', {}, async ({ request }): Promise<ShopGeoDto> => ({
  country: requestCountry(request),
}));
