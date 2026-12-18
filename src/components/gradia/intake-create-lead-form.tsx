"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { acceptPublicIntakeLead } from "@/app/actions/intake-identity"
import { Button } from "@/components/ui/button"

export function IntakeCreateLeadForm({shopId,workflowId,revision,commandId,source="website inquiry",savedAs}:{
 source?:string;/** The exact contact details the new customer is saved with. */savedAs?:string;shopId:string;workflowId:string;revision:number;commandId:string
}){
 const [confirmed,setConfirmed]=useState(false)
 const [message,setMessage]=useState("")
 const [failed,setFailed]=useState(false)
 const [busy,start]=useTransition()
 const router=useRouter()
 return <form className="space-y-3 border-t border-border pt-4" onSubmit={(event)=>{
  event.preventDefault()
  if(!confirmed||busy)return
  start(async()=>{
   try{
    const result=await acceptPublicIntakeLead({shopId,workflowId,revision,commandId,confirmed})
    setMessage(result.message);setFailed(!result.ok)
    if(result.ok){toast.success(result.message);router.push(`/intake/${workflowId}?shop=${shopId}`)}
   }catch{setFailed(true);setMessage("Result uncertain. Refresh intake before trying again.")}
  })
 }}>
  <p className="text-sm font-medium text-foreground">New customer?</p>
  <p className="text-sm text-muted-foreground">
   Create one customer and one New pipeline lead from this {source}. Search existing customers first; this action never sends a message or grants consent.
  </p>
  {savedAs?<p className="break-words text-sm text-foreground">{savedAs}</p>:null}
  <label className="flex min-h-11 items-start gap-2 text-sm text-foreground">
   <input type="checkbox" className="mt-1 size-4 accent-primary" checked={confirmed} disabled={busy}
    onChange={(event)=>{setConfirmed(event.target.checked);setFailed(false);setMessage("")}}/>
   I reviewed the submitted name and contact details and confirm this is a genuinely new customer.
  </label>
  <Button type="submit" className="min-h-11" disabled={!confirmed||busy}>
   {busy?"Creating…":"Create customer + lead"}
  </Button>
  {message?<p role={failed?"alert":"status"} className="text-sm">{message}</p>:null}
 </form>
}
