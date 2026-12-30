# Parcel lab

This fictional lab has no connected hosts. These are operator notes for a future rehearsal. No incident is active and
the procedure has never been drilled.

The P3 runbook owner and primary on-call is @parcel-alex. The secondary is @parcel-sam. An operator with sudo on the
lab Linux host can start the spare worker when the Parcel dashboard shows either a queue above 500 jobs for five
minutes or an oldest job over ten minutes. Stop if the primary worker is unhealthy or the spare is already active.

Check the spare with `systemctl is-active parcel-spare.service`. Expect `inactive` before starting. Use
`sudo systemctl start parcel-spare.service` and confirm `active`. Within ten minutes the queue must stay below 100 jobs
and the oldest job below two minutes for five consecutive minutes. If either check fails, restore the prior state with
`sudo systemctl stop parcel-spare.service`, confirm `inactive` and escalate to the primary. Escalate to the secondary
if recovery takes more than 15 minutes.
