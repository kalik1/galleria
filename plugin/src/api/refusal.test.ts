import { errorText, refusal } from './client';

describe('refusal', () => {
  it('says what the user may not do, without the account and the group', () => {
    expect(
      refusal(
        'pods is forbidden: User "system:serviceaccount:t:v" cannot list resource "pods" in API group "" in the namespace "shop"'
      )
    ).toBe('Your user may not list pods in shop.');
    expect(
      refusal(
        'x is forbidden: User "u" cannot get resource "repositories" in API group "hub.galleria.magesgate.com" at the cluster scope'
      )
    ).toBe('Your user may not get repositories in the whole cluster.');
    expect(refusal('something else')).toBe('Not allowed: something else');
  });
});

describe('errorText', () => {
  it('a release managed elsewhere did not change meanwhile', () => {
    const why =
      'Managed elsewhere: shop was not uninstalled, because the Argo CD application store';
    expect(errorText({ status: 409, message: `Conflict - ${why}` })).toBe(why);
    expect(errorText({ status: 409, message: 'Conflict - the object has been modified' })).toBe(
      'Changed meanwhile: the object has been modified'
    );
  });
});
