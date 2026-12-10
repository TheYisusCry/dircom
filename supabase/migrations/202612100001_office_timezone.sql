begin;

-- Change only the default for future deliveries; preserve existing calendar dates.
alter table public.coffee_deliveries
  alter column delivery_date
  set default (current_timestamp at time zone 'America/Santo_Domingo')::date;

commit;
