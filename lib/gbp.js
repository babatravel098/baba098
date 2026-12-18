const crypto=require('node:crypto')
const {GoogleAuth,OAuth2Client}=require('google-auth-library')
const scope='https://www.googleapis.com/auth/business.manage'
const keyName='baba.gbp.gorakhpur.v1'
const origin='https://babatravelgkp.vercel.app'
function seal(key,value) {
 const iv=crypto.randomBytes(12), cipher=crypto.createCipheriv('aes-256-gcm',key,iv)
 const body=Buffer.concat([cipher.update(value,'utf8'),cipher.final()])
 return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64url')
}
function unseal(key,s) {
 const b=Buffer.from(s,'base64url'), cipher=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12))
 cipher.setAuthTag(b.subarray(12,28))
 return Buffer.concat([cipher.update(b.subarray(28)),cipher.final()]).toString()
}
async function vault(sheetId){
 const auth=new GoogleAuth({credentials:JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),scopes:['https://www.googleapis.com/auth/spreadsheets']})
 const c=await auth.getClient()
 const root='https://sheets.googleapis.com/v4/spreadsheets/'+sheetId
 const call=async(path,data)=>(await c.request({url:root+path,method:'POST',data,timeout:8000})).data
 const lookup={metadataKey:keyName,visibility:'PROJECT',locationType:'SPREADSHEET'}
 const record=(await call('/developerMetadata:search',{dataFilters:[{developerMetadataLookup:lookup}]})).matchedDeveloperMetadata?.[0]?.developerMetadata
 return {stored:record?.metadataValue,save:async value=>{
 const metadataId=record?.metadataId
 const request=!value?{deleteDeveloperMetadata:{dataFilter:{developerMetadataLookup:lookup}}}:record?
 {updateDeveloperMetadata:{dataFilters:[{developerMetadataLookup:{metadataId}}],developerMetadata:{metadataValue:value},fields:'metadataValue'}}:
 {createDeveloperMetadata:{developerMetadata:{metadataKey:keyName,visibility:'PROJECT',location:{spreadsheet:true},metadataValue:value}}}
 if(value||record)await call(':batchUpdate',{requests:[request]})
 }}
}
async function get(url,token){
 const response=await fetch(url,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(8000),redirect:'error'})
 if(!response.ok)throw Error('api')
 return response.json()
}
function matches(l){
 const addr=l.storefrontAddress
 const cid=l.metadata?.mapsUri?.match(/[?&]cid=(\d+)/)?.[1]
 if(cid)return cid==='17505352600931868772'
 return /^Baba Tour (and|&) Travels$/i.test(l.title)&&/^Gorakhpur$/i.test(addr?.locality)&&addr?.postalCode==='273001'&&/railway station (road|rd)/i.test(addr.addressLines?.join(' '))
}
async function locate(token){
 const accounts=await get('https://mybusinessaccountmanagement.googleapis.com/v1/accounts',token)
 const found=[]
 for(const a of accounts.accounts||[]){
 if(!/^accounts\/\d+$/.test(a.name))continue
 const result=await get('https://mybusinessbusinessinformation.googleapis.com/v1/'+a.name+'/locations?pageSize=100&readMask=name,title,storefrontAddress,metadata',token)
 for(const l of result.locations||[])if(matches(l)&&/^locations\/\d+$/.test(l.name))found.push(a.name+'/'+l.name)
 }
 if(new Set(found.map(n=>n.split('/')[3])).size!==1)throw Error('location')
 return found[0]
}
async function reviews(req,res,ctx){
 const {clientId,allowedEmail,sheetId,sessionKey,sendJson}=ctx
 const send=(status,obj)=>sendJson(res,status,obj)
 if(req.headers.origin!==origin||req.headers['x-crm-reviews']!=='1')return send(403,{error:'Open the production CRM.'})
 try {
 const secret=process.env.GBP_CLIENT_SECRET?.trim()
 if(!secret)return send(503,{error:'Google Reviews needs GBP_CLIENT_SECRET on the production server.'})
 const key=crypto.createHmac('sha256',sessionKey()).update(keyName).digest()
 const db=await vault(sheetId)
 const oauth=new OAuth2Client(clientId,secret,origin)
 const op=req.body?.op
 if(op==='disconnect'){await db.save(null);return send(200,{connect:true})}
 let access,path
 if(op==='connect'){
 const code=req.body?.code
 if(typeof code!=='string'||!code||code.length>2048)return send(400,{error:'Missing authorization.'})
 const {tokens}=await oauth.getToken(code)
 const identity=(await oauth.verifyIdToken({idToken:tokens.id_token,audience:clientId})).getPayload()
 if(!identity?.email_verified||identity.email!==allowedEmail||!tokens.scope?.split(' ').includes(scope))return send(403,{error:'Use the CRM owner account and grant Business Profile access.'})
 if(!tokens.refresh_token)return send(409,{error:'No offline access granted. Review the Google connection before retrying.'})
 access=tokens.access_token
 path=await locate(access)
 await db.save(seal(key,JSON.stringify({refresh_token:tokens.refresh_token,path})))
 }else if(op==='list'){
 if(!db.stored)return send(200,{connect:true})
 const stored=JSON.parse(unseal(key,db.stored))
 path=stored.path
 oauth.setCredentials({refresh_token:stored.refresh_token})
 access=(await oauth.getAccessToken()).token
 }else return send(400,{error:'Unknown operation.'})
 if(!/^accounts\/\d+\/locations\/\d+$/.test(path))throw Error('location')
 const result=await get('https://mybusiness.googleapis.com/v4/'+path+'/reviews?pageSize=15&orderBy=updateTime%20desc',access)
 return send(200,{reviews:(result.reviews||[]).map(r=>({author:r.reviewer?.displayName||'Anonymous',rating:r.starRating,text:r.comment||'',date:r.updateTime})),count:result.totalReviewCount,average:result.averageRating})
 }catch(e){
 if(e.response?.data?.error==='invalid_grant')return send(401,{connect:true,error:'Reconnect the Google account.'})
 return send(502,{error:e.message==='location'?'Could not uniquely verify Railway Station Road, Gorakhpur.':'Google Reviews unavailable. Check server settings and authorization.'})
 }
}
module.exports={reviews,matches,seal,unseal}

