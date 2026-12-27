-- Active subscriptions and disabled subscriptions eligible for a final
-- installation notice occupy disjoint indexes. Both are tenant-first.
-- No endpoint, delivery secret, quiet specification or event data is copied.
CREATE INDEX subscription_filter ON subscriptions (orgid, filter) WHERE disabled_at IS NULL;
CREATE INDEX subscription_filter_final ON subscriptions (orgid, app, filter)
  WHERE disabled_at IS NOT NULL AND disabled_reason = 'uninstalled';
