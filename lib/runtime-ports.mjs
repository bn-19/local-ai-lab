import path from 'node:path';import {readFileSync,realpathSync} from 'node:fs';
export function runtimePorts(env=process.env,cwd=process.cwd()){
 const profile=env.LOCAL_LAB_DEVELOPMENT_PORT_PROFILE;if(!profile)return {api:4173,actors:7100,ollama:11435};
 const support=env.LOCAL_LAB_DEVELOPMENT_SUPPORT;
 if(profile!=='trend'||!support||!path.isAbsolute(support))throw Error('Alternate ports require the explicit isolated trend development profile');
 let marker;try{if(realpathSync(support)!==path.resolve(support)||realpathSync(cwd)!==path.join(realpathSync(support),'Runtime'))throw Error();marker=JSON.parse(readFileSync(path.join(support,'development-profile.json'),'utf8'));}catch{throw Error('Development ports require a separate real support directory and Runtime');}
 if(marker.profile!=='trend'||marker.isolated!==true)throw Error('Development profile marker missing; normal app storage was not used');
 return {api:4174,actors:7101,ollama:11436};
}

export const actorRuntimeURL=(ports=runtimePorts())=>`http://127.0.0.1:${ports.actors}/v1/projects/local/actors`;
