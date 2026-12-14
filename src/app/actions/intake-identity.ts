'use server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireUser } from '@/lib/shop'
import { createClient } from '@/lib/supabase/server'
import { intakeCreateLeadSchema, intakeLinkSchema } from '@/lib/intake-identity'
import { STRINGS } from '@/lib/strings'
export async function linkIntakeIdentity(input:unknown):Promise<{ok:true;message:string}|{ok:false;message:string}>{
 const parsed=intakeLinkSchema.safeParse(input)
 if(!parsed.success)return {ok:false,message:'Choose a customer and confirm the reviewed identity first.'}
 await requireUser()
 const db=await createClient(),c=parsed.data
 try{
  const result=await db.rpc('link_intake_customer',{p_shop:c.shopId,p_workflow:c.workflowId,p_revision:c.revision,p_customer:c.customer.id,p_snapshot:c.customer,p_command:c.commandId})
  if(result.error || result.data?.workflow_id!==c.workflowId || !['linked','already_recorded'].includes(result.data?.status))return {ok:false,message:'The link could not be confirmed. Refresh and check current access, intake and customer details before trying again.'}
  revalidatePath('/intake');revalidatePath(`/intake/${c.workflowId}`);revalidatePath('/dashboard')
  return {ok:true,message:'Identity link recorded. No message was sent and qualification has not started.'}
 }catch{return {ok:false,message:'The result is uncertain. Refresh the queue before trying again.'}}
}

export async function acceptPublicIntakeLead(input:unknown):Promise<
 {ok:true;message:string;leadId:string}|{ok:false;message:string}
>{
 const parsed=intakeCreateLeadSchema.safeParse(input)
 if(!parsed.success)return {ok:false,message:'Confirm the reviewed inquiry first.'}
 await requireUser()
 const db=await createClient(),c=parsed.data
 try{
  const result=await db.rpc('accept_public_intake_lead',{
   p_shop:c.shopId,p_workflow:c.workflowId,p_revision:c.revision,p_command:c.commandId,
  })
  if(result.error){
   const {code,message}=result.error
   return {ok:false,message:code==='PT409' && message.includes('Existing customer')
    ? 'This contact already matches a customer. Link that customer instead to avoid a duplicate.'
    : code==='PT409' && message.includes('lead proposal')
     ? 'This text already has a lead in Approvals. Decide on it there first.'
     : code==='22023' && message.includes('Contact details')
      ? STRINGS.pages.inquiry.identity.noContact
      : 'The inquiry changed or could not be confirmed. Refresh intake before trying again.'}
  }
  const data=result.data as Record<string,unknown>|null
  if(!data || !['created','already_recorded'].includes(String(data.status))
   || data.workflow_id!==c.workflowId || !z.string().uuid().safeParse(data.lead_id).success){
   return {ok:false,message:'The result could not be confirmed. Refresh intake before trying again.'}
  }
  revalidatePath('/intake');revalidatePath(`/intake/${c.workflowId}`);revalidatePath('/dashboard');revalidatePath('/customers')
  return {ok:true,message:'Customer and pipeline lead created. No message was sent and no consent was recorded.',leadId:String(data.lead_id)}
 }catch{return {ok:false,message:'The result is uncertain. Refresh intake before trying again.'}}
}
