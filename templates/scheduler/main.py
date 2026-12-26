from apscheduler.schedulers.blocking import BlockingScheduler

from jobs.hello import hello


def main() -> None:
    scheduler = BlockingScheduler()
    scheduler.add_job(hello, "interval", seconds=10)
    # scheduler.add_job(hello, "cron", hour=9, minute=0)
    print("Running, press Ctrl+C to stop")
    scheduler.start()


if __name__ == "__main__":
    main()
