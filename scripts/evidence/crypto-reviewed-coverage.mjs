// A review note is valid only for the exact source blob it describes.
// This is coverage accounting, NOT an automated semantic/security review.
const oid=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const exact=(x,fields)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&
  Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
const nonempty=(x,max)=>typeof x==='string'&&x.length>0&&x.length<=max;
export function summarizeReviewedBoundaries(files,manifest,manifestBlob){
  if(!exact(manifest,['schema','sourceCommit','limitation','records'])||
    manifest.schema!=='ei.crypto-reviewed-boundaries.v1'||
    !oid.test(manifest.sourceCommit)||!oid.test(manifestBlob)||
    !nonempty(manifest.limitation,1024)||!Array.isArray(manifest.records)||
    !manifest.records.length||manifest.records.length>512)throw Error('Invalid reviewed boundary manifest');
  const current=new Map(files.map(file=>[file.path,file]));
  const notes=new Map();
  for(const record of manifest.records){
    if(!exact(record,['path','blob','category','note'])||!nonempty(record.path,1024)||
      !oid.test(record.blob)||!nonempty(record.category,128)||!nonempty(record.note,1024)||
      notes.has(record.path))throw Error('Invalid or duplicate reviewed boundary record');
    notes.set(record.path,record);
  }
  const annotatedFiles=manifest.records.map(record=>{
    const file=current.get(record.path);
    return {path:record.path,reviewedBlob:record.blob,currentBlob:file?.blob??null,
      category:record.category,status:!file?'absent-or-outside-scan':
        file.blob===record.blob?'exact-note':'stale-note'};
  });
  const byScope={};
  const candidatePathsWithoutExactNote=[];
  for(const file of files){
    if(!file.candidates.length)continue;
    const counts=byScope[file.scope]??={candidateFiles:0,exactNotes:0,staleNotes:0,unannotated:0};
    counts.candidateFiles++;
    const note=notes.get(file.path);
    if(note?.blob===file.blob)counts.exactNotes++;
    else{
      candidatePathsWithoutExactNote.push(file.path);
      if(note)counts.staleNotes++;else counts.unannotated++;
    }
  }
  return {schema:'ei.crypto-reviewed-coverage.v1',reviewSourceCommit:manifest.sourceCommit,
    manifestBlob,limitation:manifest.limitation,annotatedFiles,byScope,candidatePathsWithoutExactNote,
    semanticAuditComplete:false};
}
