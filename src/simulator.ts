import { signToken } from './lib/auth';
import { prisma } from './lib/db';
import { saveRiderLocation } from './services/locations';
import { enqueueDispatch } from './lib/queue';
import { Role, PaymentStatus, OrderStatus } from '@prisma/client';
const center={lat:15.3647,lng:75.124};
async function main(){
 const restaurant=await prisma.user.create({data:{role:Role.RESTAURANT,name:'sim-restaurant'}});
 const customers=await Promise.all(Array.from({length:200},(_,i)=>prisma.user.create({data:{role:Role.CUSTOMER,name:`sim-customer-${i}`} })));
 const riders=await Promise.all(Array.from({length:100},async(_,i)=>{const u=await prisma.user.create({data:{role:Role.RIDER,name:`sim-rider-${i}`}});const r=await prisma.rider.create({data:{userId:u.id,capacity:2,lastSeenAt:new Date()}});return r;}));
 for(let i=0;i<riders.length;i++) await saveRiderLocation(riders[i].id,center.lat+(Math.random()-.5)*.03,center.lng+(Math.random()-.5)*.03);
 const orders=await Promise.all(customers.map((c,i)=>prisma.order.create({data:{customerId:c.id,restaurantId:restaurant.id,total:99.5,pickupLat:center.lat+(Math.random()-.5)*.02,pickupLng:center.lng+(Math.random()-.5)*.02,dropoffLat:center.lat+.01,dropoffLng:center.lng+.01,idempotencyKey:`sim-${i}`,paymentStatus:PaymentStatus.PAID,status:OrderStatus.READY}})));
 await Promise.all(orders.map(o=>enqueueDispatch(o.id)));
 console.log(`Created ${orders.length} orders and ${riders.length} riders. Move riders with POST /api/riders/:id/location using their JWTs.`);
 setInterval(async()=>{for(const r of riders){const lat=center.lat+(Math.random()-.5)*.04,lng=center.lng+(Math.random()-.5)*.04;await saveRiderLocation(r.id,lat,lng);await prisma.rider.update({where:{id:r.id},data:{lastSeenAt:new Date()}});}},5000);
}
main().catch(e=>{console.error(e);process.exit(1);});
