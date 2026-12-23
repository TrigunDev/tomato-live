import { Router } from 'express';
import { z } from 'zod';
import { OfferStatus, Role } from '@prisma/client';
import { prisma } from '../lib/db';
import { authenticate, allow } from '../middleware/auth';
import { HttpError } from '../lib/errors';
import { saveRiderLocation } from '../services/locations';
import { estimateEtaSeconds } from '../services/eta';
import { publishEphemeralOrderEvent, publishOrderEvent } from '../services/events';
import { env } from '../config/env';
import { enqueueDispatch } from '../lib/queue';
const router=Router(); router.use(authenticate,allow(Role.RIDER));
async function riderForUser(userId:string){const r=await prisma.rider.findUnique({where:{userId}});if(!r)throw new HttpError(404,'Rider profile not found','NOT_FOUND');return r;}
router.post('/:id/location',async(req,res,next)=>{try{const rider=await riderForUser(req.user!.sub);if(rider.id!==req.params.id)throw new HttpError(403,'Cannot update another rider location','FORBIDDEN');const b=z.object({lat:z.number().min(-90).max(90),lng:z.number().min(-180).max(180)}).parse(req.body);await saveRiderLocation(rider.id,b.lat,b.lng);await prisma.rider.update({where:{id:rider.id},data:{lastSeenAt:new Date(),isActive:true}});const active=await prisma.order.findMany({where:{riderId:rider.id,status:{in:['READY','PICKED_UP']}} ,select:{id:true,dropoffLat:true,dropoffLng:true}});for(const o of active){const eta=estimateEtaSeconds({lat:b.lat,lng:b.lng},{lat:o.dropoffLat,lng:o.dropoffLng});await publishEphemeralOrderEvent(o.id,'rider.location',{riderId:rider.id,lat:b.lat,lng:b.lng,eta_seconds:eta});}const waiting=await prisma.order.findMany({where:{status:'READY',riderId:null,activeOfferId:null},select:{id:true},orderBy:{createdAt:'asc'},take:500});for(const o of waiting)await enqueueDispatch(o.id);res.json({ok:true,received_at:new Date().toISOString()});}catch(e){next(e);}});
router.get('/:id/offers',async(req,res,next)=>{try{const rider=await riderForUser(req.user!.sub);if(rider.id!==req.params.id)throw new HttpError(403,'Forbidden','FORBIDDEN');const offers=await prisma.offer.findMany({where:{riderId:rider.id,status:OfferStatus.PENDING,expiresAt:{gt:new Date()}},select:{id:true,orderId:true,dispatchBatchId:true}});res.json({offers:offers.map(o=>({offer_id:o.id,order_id:o.orderId,batch_id:o.dispatchBatchId}))});}catch(e){next(e);}});
router.post('/:id/batches/:batchId/accept',async(req,res,next)=>{
  try {
    const rider=await riderForUser(req.user!.sub);
    if(rider.id!==req.params.id)throw new HttpError(403,'Forbidden','FORBIDDEN');

    const result=await prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "DispatchBatch" WHERE id = ${req.params.batchId} FOR UPDATE`;
      const batch=await tx.dispatchBatch.findUnique({
        where:{id:req.params.batchId},
        include:{offers:true}
      });

      if(!batch||batch.riderId!==rider.id)throw new HttpError(404,'Batch not found','NOT_FOUND');
      if(batch.offers.length!==2||batch.expiresAt<=new Date()||
        batch.offers.some(o=>o.status!==OfferStatus.PENDING||o.expiresAt<=new Date())){
        throw new HttpError(409,'Batch expired or unavailable','BATCH_EXPIRED');
      }

      const orderIds=batch.offers.map(o=>o.orderId).sort();
      for(const id of orderIds){
        await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} FOR UPDATE`;
      }

      const orders=await tx.order.findMany({where:{id:{in:orderIds}}});
      if(orders.length!==2||orders.some(order=>
        order.status!=='READY'||order.riderId||
        !batch.offers.some(offer=>offer.orderId===order.id&&order.activeOfferId===offer.id)
      )){
        throw new HttpError(409,'One or more batch orders are no longer available','BATCH_UNAVAILABLE');
      }

      await tx.$queryRaw`SELECT id FROM "Rider" WHERE id = ${rider.id} FOR UPDATE`;
      const lockedRider=await tx.rider.findUnique({where:{id:rider.id}});
      if(!lockedRider||lockedRider.activeLoad<2||lockedRider.activeLoad>lockedRider.capacity){
        throw new HttpError(409,'Rider capacity reservation is invalid','CAPACITY_CONFLICT');
      }

      const assigned=[];
      for(const offer of batch.offers){
        await tx.offer.update({
          where:{id:offer.id},
          data:{status:OfferStatus.ACCEPTED,respondedAt:new Date()}
        });
        const updated=await tx.order.update({
          where:{id:offer.orderId},
          data:{riderId:rider.id,activeOfferId:null}
        });
        assigned.push(updated);
      }
      return assigned;
    });

    for(const order of result){
      await publishOrderEvent(order.id,'rider.assigned',{riderId:rider.id,batchId:req.params.batchId});
    }
    res.json({
      batch_id:req.params.batchId,
      assigned:true,
      orders:result.map(order=>({order_id:order.id,status:order.status}))
    });
  }catch(e){next(e);}
});router.post('/:id/offers/:offerId/accept',async(req,res,next)=>{try{const rider=await riderForUser(req.user!.sub);if(rider.id!==req.params.id)throw new HttpError(403,'Forbidden','FORBIDDEN');const result=await prisma.$transaction(async tx=>{const offer=await tx.offer.findUnique({where:{id:req.params.offerId}});if(!offer||offer.riderId!==rider.id)throw new HttpError(404,'Offer not found','NOT_FOUND');if(offer.dispatchBatchId)throw new HttpError(409,'This offer belongs to a batch. Accept the entire batch instead.','BATCH_ACCEPT_REQUIRED');await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${offer.orderId} FOR UPDATE`;const fresh=await tx.offer.findUnique({where:{id:offer.id}});const order=await tx.order.findUnique({where:{id:offer.orderId}});if(!fresh||fresh.status!==OfferStatus.PENDING||fresh.expiresAt<=new Date()||!order||order.status!=='READY'||order.activeOfferId!==fresh.id||order.riderId)throw new HttpError(409,'Offer expired or no longer available','OFFER_EXPIRED');
      await tx.$queryRaw`SELECT id FROM "Rider" WHERE id = ${rider.id} FOR UPDATE`;
      const lockedRider = await tx.rider.findUnique({where:{id:rider.id}});
      if(!lockedRider||lockedRider.activeLoad<1||lockedRider.activeLoad>lockedRider.capacity)throw new HttpError(409,'Rider capacity reservation is invalid','CAPACITY_CONFLICT');
      await tx.offer.update({where:{id:fresh.id},data:{status:OfferStatus.ACCEPTED,respondedAt:new Date()}});const updated=await tx.order.update({where:{id:order.id},data:{riderId:rider.id,activeOfferId:null}});return updated;});await publishOrderEvent(result.id,'rider.assigned',{riderId:rider.id});res.json({order_id:result.id,status:result.status,assigned:true});}catch(e){next(e);}});
export default router;



