import { describe, expect, it } from 'vitest';
import { decodeNativePortalWorkspace } from './native-portal-workspace';

const packageId = '587635b8-c0e9-4339-9a3b-132e1052791c';
const valid = {
  nativeValidatedPackagesOnly:true,engagementCount:1,
  firstSignIn:{completed:true,identityPath:'UNOBSERVED',canComplete:false,message:'Current terms recorded.'},
  pendingOnboarding:null,requests:null,hasMoreRequests:null,
  packages:[{id:packageId,framework:'IFRS-2029',periodStart:'2029-01-01',periodEnd:'2029-12-31',currency:'QAR'}],
  asOfDateUtc:'2029-12-31',hasMorePackages:false,packagePage:0,packagePageSize:10,
};
describe('validated native portal package workspace', () => {
  it('retains unavailable cohorts as null without claiming an empty assigned request list', () => {
    const r = decodeNativePortalWorkspace(valid,'root');
    expect(r.requests).toBeNull();
    expect(r.hasMoreRequests).toBeNull();
    expect(r.packages[0]?.id).toBe(packageId);
  });
  it('rejects broader legacy/hybrid summaries and missing exact completed consent', () => {
    expect(() => decodeNativePortalWorkspace({...valid,requests:[]},'root')).toThrow();
    expect(() => decodeNativePortalWorkspace({...valid,hasMoreRequests:false},'root')).toThrow();
    expect(() => decodeNativePortalWorkspace({...valid,firstSignIn:{...valid.firstSignIn,completed:false}},'root')).toThrow();
  });
  it('rejects duplicates, misleading pagination and invalid period dates', () => {
    expect(() => decodeNativePortalWorkspace({...valid,hasMorePackages:true},'root')).toThrow();
    expect(() => decodeNativePortalWorkspace({...valid,packages:[...valid.packages,...valid.packages]},'root')).toThrow();
    expect(() => decodeNativePortalWorkspace({...valid,packages:[{...valid.packages[0],periodEnd:'2029-02-30'}]},'root')).toThrow();
  });
});
