import {readFileSync} from 'node:fs';
import {assertDossierPrimaryWitness} from './scripts/lib/people-identity-dossiers.mjs';
import {localNameKeys} from './scripts/lib/people-resolution.mjs';
import {loadProperNounMatcher} from './scripts/lib/people-candidates.mjs';
import {pinnedIdentityChapterContext} from './scripts/lib/people-pinned-identity-source.mjs';
const root='data/people/generated/chapter-owners/coordinator-six-retained-identity-20261207/verified-evidence/xintangshu-012';
const view=JSON.parse(readFileSync(root+'/accepted-scope-view.json'));
const context=pinnedIdentityChapterContext(process.cwd(),'2e7469a6eca340ec4c7ec2d95f17041a44bf56ea');
const chapter=context.load('xintangshu','012',{properNounMatcher:loadProperNounMatcher()});
const units=new Map(chapter.packet.units.map(u=>['xintangshu:012:'+u.id,u.zh]));
const source=units.get('xintangshu:012:s0016');
const canonical=new Map(Object.entries(view.localPersonMap));
for(const localId of ['xintangshu:012:p003','xintangshu:012:p004']){
 const who=chapter.localPeople.get(localId);
 const evidence={localId,book:'xintangshu',chapter:'012',unitId:'s0016',quote:'曾孫開元神武皇帝臣某，敢昭告于高祖神堯皇帝'};
 if(!source.includes(evidence.quote)) throw Error('Exact source quote changed');
 assertDossierPrimaryWitness(evidence,who,units,localNameKeys,new Map(),chapter.localPeople,canonical);
 console.log(JSON.stringify({localId,exactChineseWitnessValidated:true}));
}
