import pygame

SPEED = 300


class Player:
    def __init__(self, x: float, y: float) -> None:
        self.position = pygame.Vector2(x, y)

    def update(self, keys: pygame.key.ScancodeWrapper, seconds: float) -> None:
        self.position.x += (keys[pygame.K_RIGHT] - keys[pygame.K_LEFT]) * SPEED * seconds
        self.position.y += (keys[pygame.K_DOWN] - keys[pygame.K_UP]) * SPEED * seconds

    def draw(self, screen: pygame.Surface) -> None:
        pygame.draw.circle(screen, "white", self.position, 20)
