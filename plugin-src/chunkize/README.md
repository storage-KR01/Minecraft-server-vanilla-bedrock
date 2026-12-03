# Chunkize verified persistence

This fork is based on Chunkize 1.1.0. It counts a chunk as covered after a Bedrock save snapshot contains the latest live version, finalized marker, and terrain subchunk. The End also accepts finalized, versioned biome data for empty chunks. Coverage checks replay the active LevelDB journal and honor deletions. A short save hold pins the snapshot files. Saves resume before a worker analyzes their contents.

The scheduler gives loaded chunks and their neighbors time to settle. To make clean terrain eligible for saving, the plugin temporarily changes a selected air block and restores it in the same server tick with physics disabled. A solid Nether chunk can use plain netherrack on a retry. The plugin verifies the exact original block state after restoration and skips chunks that passed the initial coverage audit. Neighboring chunks may still load or generate as part of Bedrock's ticking-area margin. Unverified targets are retried and any remaining gaps are reported. A manual resume rechecks the saved world and skips verified chunks.

Automatic resume is disabled. The save coordination lock is shared with the existing GitHub backup job. Both processes must keep using the same lock file.

## Set up terminal commands

Run the following in Bash. Centers and radius are in blocks in the selected dimension. Coverage reports use chunk coordinates. Both start commands skip chunks that are already saved. The three speed modes allow up to one, two, or three concurrent ticking areas respectively.

```bash
cd /home/mcadmin/Minecraft-server-vanilla-bedrock

mc() {
  timeout 5 bash -c 'printf "%s\n" "$*" > /run/mc-bedrock/console' _ "$@"
}

radius=2500
dimension=overworld     # overworld, nether, or the_end
center_x=0
center_z=0
shape=square            # square or circle
speed=medium            # light, medium, or intense
```

## Start or audit a region

Use either start command for a new plan. Run the audit by itself before starting or after the job completes.

```bash
mc chunkize start "$radius" "$dimension" "$center_x" "$center_z" "$shape" "$speed"
mc chunkize missing "$radius" "$dimension" "$center_x" "$center_z" "$shape" "$speed"

mc chunkize audit "$radius" "$dimension" "$center_x" "$center_z" "$shape"
journalctl -u mc-bedrock.service --since '5 minutes ago' --no-pager | rg 'Coverage verified|Coverage audit failed'
python3 -m json.tool plugins/chunkize/coverage.json
```

Wait for the new audit log line before reading the report. Check its `verified_at`, dimension, and center. A completed generation writes a report after rescanning the whole requested region. The `missing` array contains each unverified chunk coordinate.

```bash
mc chunkize status
journalctl -fu mc-bedrock.service | rg --line-buffered 'Chunkize'
mc chunkize pause
mc chunkize resume
mc chunkize cancel
```

Cancel removes the plan and releases Chunkize areas. World terrain already saved remains available. Pause and restart both require a new manual resume.

## Backups

You can leave the timer running. If Chunkize holds the lock, the backup script skips that check and the timer checks again. If a backup holds the lock, Chunkize waits before using save hold. Avoid manual save hold or save resume while either task is operating. Use these commands for a maintenance window if you want the two workloads fully separated.

```bash
sudo systemctl stop mc-bedrock-backup.timer
while systemctl is-active --quiet mc-bedrock-backup.service; do sleep 2; done

# After the generation session, or after pausing it
sudo systemctl start mc-bedrock-backup.timer
systemctl list-timers mc-bedrock-backup.timer --all --no-pager

# Optional immediate backup while generation is paused or finished
sudo -u mcadmin /usr/local/bin/mc-bedrock-backup --force
```

## Build

```bash
python3 plugin-src/chunkize/build_wheel.py /tmp/chunkize-wheel
```

Keep one Chunkize wheel in the active plugins directory. The default production radius cap is 5,000 blocks. The plugin pauses on unreadable or unsupported LevelDB data and reports an audit failure. A hard process interruption between the two marker writes could leave a single marker block. Use a planned maintenance window for large production jobs.
