import { redis, geoKey } from '../lib/redis';
import { env } from '../config/env';
export async function saveRiderLocation(riderId: string, lat: number, lng: number) {
  const now = Date.now();
  await redis.multi().geoadd(geoKey, lng, lat, riderId).hset(`tomato:rider:${riderId}:location`, { lat: String(lat), lng: String(lng), at: String(now) }).expire(`tomato:rider:${riderId}:location`, env.locationTtlSeconds * 2).set(`tomato:rider:${riderId}:heartbeat`, String(now), 'EX', env.locationTtlSeconds).exec();
}
export async function nearestRiderIds(lat: number, lng: number, radiusKm: number, count = 100) {
  const result = await redis.call('GEOSEARCH', geoKey, 'FROMLONLAT', String(lng), String(lat), 'BYRADIUS', String(radiusKm), 'km', 'ASC', 'COUNT', String(count)) as string[];
  return result ?? [];
}
export async function readRiderLocation(riderId: string) {
  const values = await redis.hgetall(`tomato:rider:${riderId}:location`);
  if (!values.lat || !values.lng || Date.now() - Number(values.at) > env.locationTtlSeconds * 1000) return null;
  return { lat: Number(values.lat), lng: Number(values.lng), at: new Date(Number(values.at)).toISOString() };
}
