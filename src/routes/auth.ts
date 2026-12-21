import { Router } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/db';
import { signToken } from '../lib/auth';
import { HttpError } from '../lib/errors';
const router = Router();
router.post('/register', async (req,res,next) => { try { const b=z.object({email:z.string().trim().toLowerCase().email(),password:z.string().min(8).max(128),name:z.string().min(1),role:z.literal('CUSTOMER').default('CUSTOMER')}).parse(req.body); const user=await prisma.user.create({data:{email:b.email,passwordHash:await bcrypt.hash(b.password,12),name:b.name,role:b.role}}); if(user.role==='RIDER') await prisma.rider.create({data:{userId:user.id}}); res.status(201).json({token:signToken({sub:user.id,role:user.role}),user:{id:user.id,role:user.role,name:user.name}}); } catch(e){next(e);} });
router.post('/login', async (req,res,next) => { try { const b=z.object({email:z.string().trim().toLowerCase().email(),password:z.string().min(1).max(128)}).parse(req.body); const user=await prisma.user.findUnique({where:{email:b.email}}); if(!user?.passwordHash || !(await bcrypt.compare(b.password,user.passwordHash))) throw new HttpError(401,'Invalid credentials','INVALID_CREDENTIALS'); res.json({token:signToken({sub:user.id,role:user.role}),user:{id:user.id,role:user.role}}); } catch(e){next(e);} });
export default router;


